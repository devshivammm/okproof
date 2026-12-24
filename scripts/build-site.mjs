// Builds the static docs site (GitHub Pages) with no dependencies.
//
//   node scripts/build-site.mjs [--root <dir>] [--out <dir>]
//
// Reads README.md, WHY.md, CHANGELOG.md and docs/*.md from --root (default: the
// current directory), copies the hand-written files in <root>/site, converts the
// markdown to HTML pages, publishes the root agent-readable indexes and writes
// sitemap.xml. Output goes to --out
// (default <root>/_site). The markdown converter handles only the subset the
// docs use and never passes raw HTML through: every character of the source is
// escaped.
import { closeSync, constants, copyFileSync, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';

/** True for a regular file or folder, false for a symbolic link: the site is built from files in the repository, never from where a link points. */
const notLink = (p) => !lstatSync(p).isSymbolicLink();
import { basename, join, posix, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

export const BASE_URL = 'https://okproof.github.io/okproof/';
export const REPO_URL = 'https://github.com/okproof/okproof';
const RAW_URL = 'https://raw.githubusercontent.com/okproof/okproof/main/';
/** The 1280x640 card link previews show (Slack, X, LinkedIn, search results). An absolute URL: crawlers do not resolve relative ones. */
export const SOCIAL_IMAGE = `${RAW_URL}docs/assets/social-preview.png`;

export function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function slugify(text) {
  return text
    .toLowerCase()
    .replace(/[^a-z0-9 _-]/g, '')
    .trim()
    .replace(/ /g, '-');
}

// ---------------------------------------------------------------- inline

const SAFE_SCHEME = /^(https?|mailto):/i;
const ANY_SCHEME = /^[a-z][a-z0-9+.-]*:/i;

// The inline scanners below are plain string code, not regular expressions: each pass walks the text
// once and every "next such character" lookup is cached, so hostile input (long runs of ` * [ ] ( ))
// cannot trigger quadratic or exponential backtracking. They match exactly what these patterns did:
//   code span  (`+)([^`]|[^`][\s\S]*?[^`])\1(?!`)
//   image      !\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^)]*?&quot;)?\)
//   link       \[([^\[\]]+)\]\(([^)\s]+)(?:\s+&quot;[^)]*?&quot;)?\)
//   strong     \*\*([^*\s](?:[^*]*[^*\s])?)\*\*
//   emphasis   (^|[^*\w])\*([^*\s](?:[^*]*[^*\s])?)\*(?![*\w])

// The characters a JavaScript \s matches.
const isWs = (c) => c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) || c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff;
const isWord = (c) => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95;

// First index >= from whose char code satisfies pred (s.length when none). Queries must not go backwards,
// so each character of s is examined once per cursor.
function cursor(s, pred) {
  let at = -1;
  return (from) => {
    if (at < from) {
      at = from;
      while (at < s.length && !pred(s.charCodeAt(at))) at++;
    }
    return at;
  };
}

function codeSpans(s, make) {
  const runs = []; // flat: start, length of every maximal run of backticks
  for (let i = 0; i < s.length; ) {
    if (s.charCodeAt(i) !== 96) {
      i++;
      continue;
    }
    let j = i + 1;
    while (j < s.length && s.charCodeAt(j) === 96) j++;
    runs.push(i, j - i);
    i = j;
  }
  if (runs.length === 0) return s;
  const byLen = new Map(); // run length -> run numbers, ascending
  for (let r = 0; r < runs.length / 2; r++) {
    const len = runs[2 * r + 1];
    if (!byLen.has(len)) byLen.set(len, { at: [], cur: 0 });
    byLen.get(len).at.push(r);
  }
  // The first run of exactly n backticks after run r (queries only move forward).
  const closer = (n, r) => {
    const e = byLen.get(n);
    if (!e) return -1;
    while (e.cur < e.at.length && e.at[e.cur] <= r) e.cur++;
    return e.cur < e.at.length ? e.at[e.cur] : -1;
  };
  let out = '';
  let last = 0;
  for (let r = 0; r < runs.length / 2; ) {
    const end = runs[2 * r] + runs[2 * r + 1];
    let matched = false;
    // A run of L backticks may open a span of L, L-1, ... 1 backticks (the leftover ones stay literal).
    for (let n = runs[2 * r + 1]; n >= 1; n--) {
      const c = closer(n, r);
      if (c < 0) continue;
      out += s.slice(last, end - n) + make(s.slice(end, runs[2 * c]));
      last = runs[2 * c] + n;
      r = c + 1;
      matched = true;
      break;
    }
    if (!matched) r++;
  }
  return out + s.slice(last);
}

// Images (image = true) and links. `make(label, url)` returns the replacement.
function linkSpans(s, image, make) {
  const n = s.length;
  const nextClose = cursor(s, (c) => c === 93);
  const nextBracket = cursor(s, (c) => c === 91 || c === 93);
  const nextUrlEnd = cursor(s, (c) => c === 41 || isWs(c));
  const nextNonWs = cursor(s, (c) => !isWs(c));
  const nextParen = cursor(s, (c) => c === 41);
  let out = '';
  let last = 0;
  let i = 0;
  while (i < n) {
    const start = s.indexOf(image ? '![' : '[', i);
    if (start < 0) break;
    i = start + 1;
    const open = start + (image ? 2 : 1);
    const close = image ? nextClose(open) : nextBracket(open);
    if (close >= n) break; // no bracket left, so no later candidate can match either
    if (s.charCodeAt(close) !== 93 || (!image && close === open)) continue;
    if (s.charCodeAt(close + 1) !== 40) continue;
    const u = close + 2;
    const ue = nextUrlEnd(u);
    if (ue === u || ue >= n) continue;
    let matchEnd;
    if (s.charCodeAt(ue) === 41) matchEnd = ue + 1;
    else {
      const q = nextNonWs(ue);
      if (!s.startsWith('&quot;', q)) continue;
      const p = nextParen(q + 6);
      if (p >= n || p - 6 < q + 6 || !s.startsWith('&quot;', p - 6)) continue;
      matchEnd = p + 1;
    }
    out += s.slice(last, start) + make(s.slice(open, close), s.slice(u, ue));
    last = matchEnd;
    i = matchEnd;
  }
  return out + s.slice(last);
}

// s.replace(/[([^]]*)]([^)]*)/g, '$1') without backtracking: keeps each link's label, drops its target.
function stripLinks(s) {
  const nextClose = cursor(s, (c) => c === 93);
  const nextParen = cursor(s, (c) => c === 41);
  let out = '';
  let last = 0;
  for (let i = s.indexOf('['); i >= 0; i = s.indexOf('[', i + 1)) {
    const close = nextClose(i + 1);
    if (close >= s.length) break;
    if (s.charCodeAt(close + 1) !== 40) continue;
    const p = nextParen(close + 2);
    if (p >= s.length) continue;
    out += s.slice(last, i) + s.slice(i + 1, close);
    last = p + 1;
    i = p; // the next search starts at p + 1
  }
  return out + s.slice(last);
}

function strong(s) {
  const nextStar = cursor(s, (c) => c === 42);
  let out = '';
  let last = 0;
  for (let i = s.indexOf('**'); i >= 0 && i < s.length; i = s.indexOf('**', i + 1)) {
    const a = i + 2;
    const e = nextStar(a);
    if (e - a < 1 || e + 1 >= s.length || s.charCodeAt(e + 1) !== 42) continue;
    if (isWs(s.charCodeAt(a)) || isWs(s.charCodeAt(e - 1))) continue;
    out += `${s.slice(last, i)}<strong>${s.slice(a, e)}</strong>`;
    last = e + 2;
    i = e + 1; // the next search starts at e + 2
  }
  return out + s.slice(last);
}

function emphasis(s) {
  const n = s.length;
  const nextStar = cursor(s, (c) => c === 42);
  let out = '';
  let last = 0;
  let q = 0;
  while (q < n) {
    // q is where the optional one-character prefix would sit; o is the opening star.
    let o = -1;
    let prefixEnd = q;
    const c = s.charCodeAt(q);
    if (q === 0 && c === 42) o = 0;
    else if (c !== 42 && !isWord(c) && s.charCodeAt(q + 1) === 42) {
      o = q + 1;
      prefixEnd = q + 1;
    }
    if (o >= 0) {
      const a = o + 1;
      const e = nextStar(a);
      if (a < n && e - a >= 1 && e < n && !isWs(s.charCodeAt(a)) && !isWs(s.charCodeAt(e - 1))) {
        const after = e + 1 < n ? s.charCodeAt(e + 1) : -1;
        if (after !== 42 && !(after >= 0 && isWord(after))) {
          out += `${s.slice(last, prefixEnd)}<em>${s.slice(a, e)}</em>`;
          last = e + 1;
          q = e + 1;
          continue;
        }
      }
    }
    q++;
  }
  return out + s.slice(last);
}

function inline(raw, ctx) {
  const stash = [];
  const hold = (html) => {
    stash.push(html);
    return `\u0000${stash.length - 1}\u0000`;
  };
  let s = raw.replace(/\u0000/g, '');
  // code spans first, so their content is never interpreted
  s = codeSpans(s, (code) => hold(`<code>${esc(code.trim())}</code>`));
  s = esc(s);
  // images
  s = linkSpans(s, true, (alt, url) => {
    const src = ctx.image(url);
    return src ? hold(`<img src="${src}" alt="${alt}" loading="lazy">`) : alt;
  });
  // links (text may hold stashed images / code)
  s = linkSpans(s, false, (text, url) => {
    const href = ctx.link(url);
    if (!href) return text;
    const rel = /^https?:/i.test(href) ? ' rel="noopener"' : '';
    return hold(`<a href="${href}"${rel}>${text}</a>`);
  });
  s = strong(s);
  s = emphasis(s);
  for (let i = 0; i < 5 && s.includes('\u0000'); i++) {
    s = s.replace(/\u0000(\d+)\u0000/g, (_, n) => stash[Number(n)] ?? '');
  }
  return s.replace(/\u0000/g, '');
}

// ---------------------------------------------------------------- blocks

const FENCE = /^\s{0,3}(`{3,}|~{3,})\s*([A-Za-z0-9_+-]*)[^`]*$/;
// ATX heading as plain string code of /^(#{1,6})\s+(.*?)(?:\s+#+)?\s*$/ ("." never matches U+2028 / U+2029).
// Returns [line, hashes, text] or null.
function parseHeading(line) {
  let h = 0;
  while (h < line.length && line.charCodeAt(h) === 35) h++;
  if (h < 1 || h > 6 || h >= line.length || !isWs(line.charCodeAt(h))) return null;
  let k = h;
  while (k < line.length && isWs(line.charCodeAt(k))) k++;
  let end = line.length;
  while (end > k && isWs(line.charCodeAt(end - 1))) end--; // trailing blanks
  let g = end;
  while (g > k && line.charCodeAt(g - 1) === 35) g--; // closing hashes ...
  if (g < end && g > k && isWs(line.charCodeAt(g - 1))) {
    // ... count only when separated from the text by blanks
    end = g;
    while (end > k && isWs(line.charCodeAt(end - 1))) end--;
  }
  const text = line.slice(k, end);
  if (text.includes(' ') || text.includes(' ')) return null;
  return [line, line.slice(0, h), text];
}
const UL = /^(\s{0,3})([-*+])\s+(.*)$/;
const OL = /^(\s{0,3})(\d{1,9})[.)]\s+(.*)$/;
const HR = /^\s{0,3}([-*_])(\s*\1){2,}\s*$/;
const TABLE_SEP = /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)*\|?\s*$/;

function splitRow(line) {
  let t = line.trim();
  if (t.startsWith('|')) t = t.slice(1);
  const cells = [];
  let cur = '';
  let inCode = false;
  for (let i = 0; i < t.length; i++) {
    const c = t[i];
    if (c === '\\' && t[i + 1] === '|') {
      cur += '|';
      i++;
    } else if (c === '`') {
      inCode = !inCode;
      cur += c;
    } else if (c === '|' && !inCode) {
      cells.push(cur.trim());
      cur = '';
    } else cur += c;
  }
  if (cur.trim() !== '' || cells.length === 0) cells.push(cur.trim());
  return cells;
}

const startsBlock = (line) =>
  FENCE.test(line) || parseHeading(line) !== null || UL.test(line) || OL.test(line) || HR.test(line) || /^\s{0,3}>/.test(line);

/** Drops a leading `<p ...>` ... `</p>` block (the README's logo, which GitHub renders and this site does not need), with string code only. */
export function withoutHtmlHeader(md) {
  const lines = md.split(/\r?\n/);
  let start = -1;
  for (let i = 0; i < lines.length && i < 12; i++) {
    if (lines[i].trimStart().startsWith('<p ')) {
      start = i;
      break;
    }
  }
  if (start < 0) return md;
  for (let j = start; j < lines.length && j < start + 24; j++) {
    if (lines[j].includes('</p>')) return [...lines.slice(0, start), ...lines.slice(j + 1)].join('\n');
  }
  return md;
}

// GitHub's README uses standalone compatibility aliases and a disclosure
// around one fenced snippet. Only the reference renderer recognizes these shapes;
// it generates the markup instead of trusting HTML in Markdown.
const REFERENCE_ALIAS = /^<a name="([a-z0-9][a-z0-9-]{0,79})"><\/a>$/;
const PLAIN_SUMMARY = /^<summary>([^<>]{1,200})<\/summary>$/;

function fenceEnd(lines, start, fence) {
  for (let i = start + 1; i < lines.length; i++) {
    const line = lines[i].trim();
    if (line.startsWith(fence) && line.replace(/[`~]/g, '') === '') return i;
  }
  return lines.length;
}

function referenceDisclosure(lines, start, ctx) {
  if (lines[start] !== '<details>') return null;
  const summary = PLAIN_SUMMARY.exec(lines[start + 1] ?? '')?.[1];
  if (!summary?.trim()) return null;

  let first = start + 2;
  while (first < lines.length && !lines[first].trim()) first++;
  const fence = FENCE.exec(lines[first] ?? '')?.[1];
  if (!fence) return null;

  const end = fenceEnd(lines, first, fence);
  let close = end + 1;
  while (close < lines.length && !lines[close].trim()) close++;
  if (lines[close] !== '</details>') return null;

  const snippet = renderBlocks(lines.slice(first, end + 1).join('\n'), ctx);
  return { next: close + 1, html: `<details>\n<summary>${esc(summary)}</summary>\n${snippet}\n</details>` };
}

function resolveReferenceAliases(html) {
  // Headings retain their existing IDs even if an alias appears first.
  const ids = new Set(['main', ...[...html.matchAll(/<h[1-6] id="([^"]+)"/g)].map((match) => match[1])]);
  return html.replace(/<!--okproof-reference-alias:([a-z0-9-]+)-->/g, (_, alias) => {
    if (ids.has(alias)) return '';
    ids.add(alias);
    return `<span id="${esc(alias)}"></span>`;
  });
}

export function renderBlocks(src, ctx) {
  const lines = src.replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') {
      i++;
      continue;
    }
    if (ctx.referenceMarkup) {
      const alias = REFERENCE_ALIAS.exec(line)?.[1];
      if (alias) {
        out.push(`<!--okproof-reference-alias:${alias}-->`);
        i++;
        continue;
      }
      const details = referenceDisclosure(lines, i, ctx);
      if (details) {
        out.push(details.html);
        i = details.next;
        continue;
      }
    }
    let m = FENCE.exec(line);
    if (m) {
      const [, fence, lang] = m;
      const end = fenceEnd(lines, i, fence);
      const body = lines.slice(i + 1, end).join('\n');
      i = end + 1;
      const cls = lang ? ` class="language-${esc(lang)}"` : '';
      out.push(`<pre><code${cls}>${esc(body)}</code></pre>`);
      continue;
    }
    m = parseHeading(line);
    if (m) {
      const level = m[1].length;
      const text = m[2];
      const plain = stripLinks(text.replace(/`/g, '')).replace(/[*_]/g, '');
      let id = slugify(plain) || 'section';
      const n = ctx.ids.get(id) ?? 0;
      ctx.ids.set(id, n + 1);
      if (n > 0) id = `${id}-${n}`;
      if (level === 1 && ctx.title === undefined) ctx.title = plain;
      out.push(`<h${level} id="${esc(id)}">${inline(text, ctx)}</h${level}>`);
      i++;
      continue;
    }
    if (HR.test(line) && !UL.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }
    if (/^\s{0,3}>/.test(line)) {
      const body = [];
      while (i < lines.length && /^\s{0,3}>/.test(lines[i])) {
        body.push(lines[i].replace(/^\s{0,3}>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderBlocks(body.join('\n'), ctx)}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]) && lines[i + 1].includes('-')) {
      const head = splitRow(line);
      i += 2;
      const rows = [];
      while (i < lines.length && lines[i].trim() !== '' && lines[i].includes('|')) {
        rows.push(splitRow(lines[i]));
        i++;
      }
      const th = head.map((c) => `<th>${inline(c, ctx)}</th>`).join('');
      const tr = rows
        .map((r) => `<tr>${head.map((_, k) => `<td>${inline(r[k] ?? '', ctx)}</td>`).join('')}</tr>`)
        .join('');
      out.push(`<div class="table-wrap"><table><thead><tr>${th}</tr></thead><tbody>${tr}</tbody></table></div>`);
      continue;
    }
    const lm = UL.exec(line) || OL.exec(line);
    if (lm) {
      const ordered = OL.test(line) && !UL.test(line);
      const marker = ordered ? OL : UL;
      const items = [];
      while (i < lines.length) {
        const mm = marker.exec(lines[i]);
        if (!mm) break;
        const body = [mm[3]];
        i++;
        while (i < lines.length) {
          const l = lines[i];
          if (l.trim() === '') {
            // a blank line continues the item only if indented text follows
            let j = i;
            while (j < lines.length && lines[j].trim() === '') j++;
            if (j < lines.length && /^\s{2,}\S/.test(lines[j])) {
              body.push('');
              i = j;
              continue;
            }
            break;
          }
          if (/^\s{2,}\S/.test(l)) {
            body.push(l.replace(/^ {1,4}/, ''));
            i++;
            continue;
          }
          if (startsBlock(l) || l.includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1])) break;
          body.push(l); // lazy continuation
          i++;
        }
        const inner = renderBlocks(body.join('\n'), ctx).replace(/^<p>([\s\S]*?)<\/p>$/, '$1');
        items.push(`<li>${inner}</li>`);
        while (i < lines.length && lines[i].trim() === '' && i + 1 < lines.length && marker.test(lines[i + 1])) i++;
      }
      out.push(`<${ordered ? 'ol' : 'ul'}>${items.join('')}</${ordered ? 'ol' : 'ul'}>`);
      continue;
    }
    const para = [line.trim()];
    i++;
    while (i < lines.length && lines[i].trim() !== '' && !startsBlock(lines[i]) && !(lines[i].includes('|') && i + 1 < lines.length && TABLE_SEP.test(lines[i + 1]))) {
      para.push(lines[i].trim());
      i++;
    }
    out.push(`<p>${inline(para.join(' '), ctx)}</p>`);
  }
  return out.join('\n');
}

// ---------------------------------------------------------------- pages

const TITLES = {
  'README.md': 'okproof reference: CLI, GitHub Action, evidence levels, MCP server',
  'WHY.md': 'Why okproof: an auditor that tries to disprove "done"',
  'CHANGELOG.md': 'okproof changelog',
  'docs/trust.md': 'okproof trust model: what is and is not checked',
  'docs/stable-ids.md': 'Stable criterion ids in okproof proof files',
  'docs/assertion-proof.md': 'What counts as an assertion in okproof, runner by runner',
};
const DESCRIPTIONS = {
  'README.md':
    'Full okproof reference: proof files, ledger, merge gate, GitHub Action, evidence levels E0 to E4, differential proof, revert check, verifier, MCP server and CLI.',
  'WHY.md':
    'The idea behind okproof: judge each acceptance criterion with evidence, count silence against the claim, and never let the author grade the work.',
  'CHANGELOG.md': 'Release notes for okproof, newest first.',
  'docs/trust.md':
    'What okproof can and cannot guarantee, and why CODEOWNERS plus required review is the real control for proof files and ledgers.',
  'docs/stable-ids.md':
    'How to give an okproof acceptance criterion a stable id with {#id} so tests keep claiming the right criterion when lines move.',
  'docs/assertion-proof.md':
    'How okproof learns that a test made an assertion for Playwright, CTRF, JUnit and lint, what happens when the count is unknown, and the limits.',
};
const NAV = [
  ['index.html', 'Home'],
  ['reference.html', 'Reference'],
  ['readme.html', 'Documentation'],
  ['why.html', 'Why'],
  ['trust.html', 'Trust model'],
  ['stable-ids.html', 'Stable ids'],
  ['assertion-proof.html', 'Assertions'],
  ['changelog.html', 'Changelog'],
];

function plainSummary(md) {
  for (const block of md.replace(/\r\n?/g, '\n').split(/\n\s*\n/)) {
    const b = block.trim();
    if (!b || /^(#|```|~~~|\||>|[-*+]\s|\d+[.)]\s|\[!\[)/.test(b)) continue;
    const t = b
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/[`*_]/g, '')
      .replace(/\s+/g, ' ');
    return t.length > 200 ? `${t.slice(0, 197).trimEnd()}...` : t;
  }
  return 'okproof documentation.';
}

export function discoverSources(root) {
  const list = [];
  for (const f of ['README.md', 'WHY.md']) if (existsSync(join(root, f)) && notLink(join(root, f))) list.push(f);
  const docs = join(root, 'docs');
  if (existsSync(docs) && notLink(docs)) {
    for (const f of readdirSync(docs).filter((n) => n.endsWith('.md') && notLink(join(docs, n))).sort()) list.push(`docs/${f}`);
  }
  if (existsSync(join(root, 'CHANGELOG.md')) && notLink(join(root, 'CHANGELOG.md'))) list.push('CHANGELOG.md');
  return list.map((src) => {
    const base = basename(src, '.md').toLowerCase();
    const out = src === 'README.md' ? 'reference.html' : `${base.replace(/[^a-z0-9-]/g, '-')}.html`;
    return { src, out };
  });
}

function layout({ title, description, canonical, body, active }) {
  const nav = NAV.map(([href, label]) => `<a href="${href}"${href === active ? ' aria-current="page"' : ''}>${esc(label)}</a>`).join('');
  return `<!doctype html>
<html lang="en">
<head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self' data: https:; base-uri 'none'; form-action 'none'">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<meta property="og:type" content="article">
<meta property="og:site_name" content="okproof">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${SOCIAL_IMAGE}">
<meta property="og:image:alt" content="okproof: every acceptance criterion proven by a passing test">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${SOCIAL_IMAGE}">
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<link rel="stylesheet" href="style.css">
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
<header class="site-header"><div class="wrap"><a class="brand" href="index.html">okproof</a><nav aria-label="Main">${nav}<a href="${REPO_URL}" rel="noopener">GitHub</a></nav></div></header>
<main id="main" class="wrap doc">
${body}
</main>
<footer class="site-footer"><div class="wrap">okproof is open source under Apache-2.0. okproof&trade; is a trademark of the okproof project. <a href="${REPO_URL}" rel="noopener">Source</a> · <a href="https://www.npmjs.com/package/okproof" rel="noopener">npm</a></div></footer>
</body>
</html>
`;
}

export function buildSite({ root = process.cwd(), out = join(root, '_site') } = {}) {
  root = resolve(root);
  out = resolve(out);
  // This is a reviewed release marker, not the development package version.
  // Validate before touching the output directory; the build stays offline.
  const marker = join(root, 'site', 'published-version.txt');
  let publishedVersion;
  let markerFd;
  try {
    // Validate and read the same open file, rather than checking a path then reopening it.
    markerFd = openSync(marker, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(markerFd);
    if (!opened.isFile()) throw new Error('Not a regular file');
    // Where O_NOFOLLOW is unavailable, confirm the directory entry is this regular file.
    if (constants.O_NOFOLLOW === undefined) {
      const entry = lstatSync(marker);
      if (!entry.isFile() || entry.dev !== opened.dev || entry.ino !== opened.ino) throw new Error('Not a regular file');
    }
    publishedVersion = readFileSync(markerFd, 'utf8').trim();
  } catch {
    throw new Error('site/published-version.txt must be a regular file containing the published stable version');
  } finally {
    if (markerFd !== undefined) closeSync(markerFd);
  }
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(publishedVersion)) {
    throw new Error('site/published-version.txt must contain a stable version (X.Y.Z)');
  }
  const sources = discoverSources(root);
  const outBySrc = new Map(sources.map((s) => [s.src, s.out]));

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });

  // hand-written files: copy, filling in {{version}}
  const siteDir = join(root, 'site');
  if (existsSync(siteDir) && notLink(siteDir)) {
    for (const f of readdirSync(siteDir)) {
      if (f === 'published-version.txt') continue;
      const from = join(siteDir, f);
      if (!notLink(from)) continue;
      if (/\.(html|xml|txt|css|svg)$/.test(f)) {
        const text = readFileSync(from, 'utf8').replace(/\{\{version\}\}/g, publishedVersion);
        writeFileSync(join(out, f), text);
      } else copyFileSync(from, join(out, f));
    }
  }

  // Publish the two public indexes verbatim, not arbitrary files from the repository root.
  for (const name of ['llms.txt', 'llms-full.txt']) {
    const from = join(root, name);
    if (existsSync(from) && lstatSync(from).isFile()) copyFileSync(from, join(out, name));
  }

  const pages = [];
  if (existsSync(join(out, 'index.html'))) pages.push('index.html');

  for (const { src, out: outName } of sources) {
    const srcDir = posix.dirname(src);
    const ctx = {
      ids: new Map(),
      title: undefined,
      referenceMarkup: src === 'README.md',
      link(url) {
        if (ANY_SCHEME.test(url)) return SAFE_SCHEME.test(url) ? url : null;
        if (url.startsWith('//')) return null;
        if (url.startsWith('#')) return url;
        const [pathPart, hash = ''] = url.split('#');
        const target = posix.normalize(posix.join(srcDir, pathPart.replace(/&amp;/g, '&')));
        if (target.startsWith('..')) return null;
        const mapped = outBySrc.get(target);
        if (mapped) return hash ? `${mapped}#${hash}` : mapped;
        return `${REPO_URL}/blob/main/${target}${hash ? `#${hash}` : ''}`;
      },
      image(url) {
        if (ANY_SCHEME.test(url)) return /^https:/i.test(url) ? url : null;
        const target = posix.normalize(posix.join(srcDir, url.replace(/&amp;/g, '&')));
        if (target.startsWith('..')) return null;
        return `${RAW_URL}${target}`;
      },
    };
    let md = readFileSync(join(root, src), 'utf8');
    // badge rows are noise on a docs page
    md = md.split(/\r?\n/).filter((l) => !/^\s*\[!\[.*\]\(.*\)\]\(.*\)\s*$/.test(l)).join('\n');
    md = withoutHtmlHeader(md);
    const rendered = renderBlocks(md, ctx);
    const html = ctx.referenceMarkup ? resolveReferenceAliases(rendered) : rendered;
    const title = TITLES[src] ?? `${ctx.title ?? basename(src, '.md')} | okproof`;
    const description = DESCRIPTIONS[src] ?? plainSummary(md);
    const page = layout({
      title,
      description,
      canonical: BASE_URL + outName,
      body: `<article>\n${html}\n</article>\n<p class="edit"><a href="${REPO_URL}/blob/main/${src}" rel="noopener">View source on GitHub</a></p>`,
      active: outName,
    });
    writeFileSync(join(out, outName), page);
    pages.push(outName);
  }

  const urls = pages.map((p) => (p === 'index.html' ? BASE_URL : BASE_URL + p));
  const sitemap = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls
    .map((u) => `  <url><loc>${esc(u)}</loc></url>`)
    .join('\n')}\n</urlset>\n`;
  writeFileSync(join(out, 'sitemap.xml'), sitemap);
  if (!existsSync(join(out, 'robots.txt'))) {
    writeFileSync(join(out, 'robots.txt'), `User-agent: *\nAllow: /\n\nSitemap: ${BASE_URL}sitemap.xml\n`);
  }
  return { out, pages };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const args = process.argv.slice(2);
  const opt = (name) => {
    const k = args.indexOf(name);
    return k >= 0 ? args[k + 1] : undefined;
  };
  const root = opt('--root') ?? process.cwd();
  const { out, pages } = buildSite({ root, out: opt('--out') ?? join(resolve(root), '_site') });
  console.log(`Built ${pages.length} pages into ${out}`);
}
