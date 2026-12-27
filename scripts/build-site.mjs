// Builds the static docs site (GitHub Pages) with no dependencies.
//
//   node scripts/build-site.mjs [--root <dir>] [--out <dir>]
//   node scripts/build-site.mjs [--root <dir>] --write-activity-doc  # reviewed snapshot mirror
//
// Reads README.md, WHY.md, CHANGELOG.md and docs/*.md from --root (default: the
// current directory), copies the hand-written files in <root>/site, converts the
// markdown to HTML pages, publishes the root agent-readable indexes and writes
// sitemap.xml. Output goes to --out
// (default <root>/_site). The markdown converter handles only the subset the
// docs use and never passes raw HTML through: every character of the source is
// escaped.
import { closeSync, constants, copyFileSync, existsSync, fstatSync, ftruncateSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from 'node:fs';

/** True for a regular file or folder, false for a symbolic link: the site is built from files in the repository, never from where a link points. */
const notLink = (p) => !lstatSync(p).isSymbolicLink();
import { basename, join, posix, resolve } from 'node:path';
import { createHash } from 'node:crypto';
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
      if (level === 2 && ctx.sections) ctx.sections.push({ id, label: plain });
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
  'examples/enterprise-rollout/README.md': 'Executable feature-flag rollout example demonstrating native tests, missing acceptance evidence, and merge-gate regression checks with okproof.',
  'docs/README.md': 'Documentation for okproof: set up acceptance evidence, verify AI coding agent changes, configure merge gates, and explore the enterprise rollout walkthrough.',
  'docs/trust.md':
    'What okproof can and cannot guarantee, and why CODEOWNERS plus required review is the real control for proof files and ledgers.',
  'docs/stable-ids.md':
    'How to give an okproof acceptance criterion a stable id with {#id} so tests keep claiming the right criterion when lines move.',
  'docs/assertion-proof.md':
    'How okproof learns that a test made an assertion for Playwright, CTRF, JUnit and lint, what happens when the count is unknown, and the limits.',
};
// One shared navigation source for the desktop sidebar and native mobile menu.
const NAV = [
  ['Explore', [['index.html', 'Home'], ['reference.html', 'Reference'], ['readme.html', 'Documentation'], ['enterprise-rollout.html', 'Enterprise walkthrough']]],
  ['Evidence', [['why.html', 'Why'], ['trust.html', 'Trust model'], ['stable-ids.html', 'Stable ids'], ['assertion-proof.html', 'Assertions']]],
  ['Project', [['changelog.html', 'Changelog'], [REPO_URL, 'GitHub'], ['https://www.npmjs.com/package/okproof', 'npm package'], [REPO_URL + '/blob/main/CONTRIBUTING.md', 'Contributing'], [REPO_URL + '/security/policy', 'Security policy']]],
];

function siteHeader({ active, available, brand, sections = [] }) {
  const links = NAV.map(([label, entries]) => {
    const items = entries.filter(([href]) => /^https:/.test(href) || available.has(href));
    if (!items.length) return '';
    return '<div class="nav-group"><p class="nav-label">' + esc(label) + '</p>' + items.map(([href, name]) =>
      `<a href="${href}"${href === active ? ' aria-current="page"' : ''}${/^https:/.test(href) ? ' rel="noopener"' : ''}>${esc(name)}</a>`).join('') + '</div>';
  }).join('');
  const sectionLinks = sections.length ? '<div class="nav-group section-index"><p class="nav-label">On this page</p>' + sections.map(({ id, label }) =>
    `<a href="#${esc(id)}">${esc(label)}</a>`).join('') + '</div>' : '';
  return `<header class="site-header"><div class="sidebar-inner">
<a class="brand" href="index.html">${brand ? '<img src="brand.svg" alt="okproof" width="543" height="150">' : 'okproof'}</a>
<nav aria-label="Main">${links}</nav>
${sectionLinks ? `<nav aria-label="On this page">${sectionLinks}</nav>` : ''}
<details class="mobile-menu"><summary>Menu</summary><nav aria-label="Mobile navigation">${links}${sectionLinks}</nav></details>
</div></header>`;
}

function copyBrand(root, out) {
  // Reuse only the repository-owned, named lockup; no remote font or image.
  const dirs = [join(root, 'docs'), join(root, 'docs', 'assets'), join(root, 'docs', 'assets', 'evidence-gate')];
  const path = join(dirs[2], 'logo-light.svg');
  if (!dirs.every(dir => existsSync(dir) && notLink(dir) && lstatSync(dir).isDirectory())
      || !existsSync(path) || !notLink(path) || !lstatSync(path).isFile() || lstatSync(path).size > 64 * 1024) return false;
  copyFileSync(path, join(out, 'brand.svg'));
  return true;
}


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
  const enterprise = 'examples/enterprise-rollout/README.md';
  if (existsSync(join(root, enterprise)) && notLink(join(root, 'examples')) && notLink(join(root, 'examples', 'enterprise-rollout')) && notLink(join(root, enterprise)) && lstatSync(join(root, enterprise)).isFile()) list.push(enterprise);
  if (existsSync(join(root, 'CHANGELOG.md')) && notLink(join(root, 'CHANGELOG.md'))) list.push('CHANGELOG.md');
  return list.map((src) => {
    const base = basename(src, '.md').toLowerCase();
    const out = src === 'README.md' ? 'reference.html' : src === enterprise ? 'enterprise-rollout.html' : `${base.replace(/[^a-z0-9-]/g, '-')}.html`;
    return { src, out };
  });
}

function layout({ title, description, canonical, body, header }) {
  return `<!doctype html>
<html lang="en">
<head>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'self'; img-src 'self' data: https:; base-uri 'none'; form-action 'none'">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
<link rel="canonical" href="${esc(canonical)}">
<meta name="robots" content="index, follow">
<meta property="og:type" content="article">
<meta property="og:site_name" content="okproof">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta property="og:url" content="${esc(canonical)}">
<meta property="og:image" content="${SOCIAL_IMAGE}">
<meta property="og:image:alt" content="okproof: acceptance evidence for pull requests">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(title)}">
<meta name="twitter:description" content="${esc(description)}">
<meta name="twitter:image" content="${SOCIAL_IMAGE}">
<link rel="icon" type="image/svg+xml" href="favicon.svg">
<link rel="stylesheet" href="style.css">
</head>
<body>
<a class="skip-link" href="#main">Skip to content</a>
${header}
<main id="main" class="wrap doc" tabindex="-1">
${body}
</main>
<footer class="site-footer"><div class="wrap">okproof is open source under Apache-2.0. okproof&trade; is a trademark of the okproof project. <a href="${REPO_URL}" rel="noopener">Source code</a> · <a href="https://www.npmjs.com/package/okproof" rel="noopener">npm package</a></div></footer>
</body>
</html>
`;
}

// Reviewed aggregate data only. No credentials, network requests, or current-clock
// dependency. A failed refresh must keep the last validated file unchanged.
function keys(value, wanted) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    && Object.keys(value).length === wanted.length && wanted.every(k => Object.hasOwn(value, k));
}
const dateMs = value => {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
  const ms = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
};
const period = (x, days) => dateMs(x.end) - dateMs(x.start) === (days - 1) * 86400000;
const count = value => Number.isSafeInteger(value) && value >= 0;
export function readActivity(root) {
  let fd;
  const path = join(root, 'site', 'activity-snapshot.json');
  try {
    if (!notLink(join(root, 'site'))) return null;
    fd = openSync(path, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    const opened = fstatSync(fd), entry = lstatSync(path);
    if (!opened.isFile() || !entry.isFile() || entry.dev !== opened.dev || entry.ino !== opened.ino || opened.size > 4096) return null;
    // A fixed-size read also bounds a file that changes after fstat.
    const bytes = Buffer.alloc(4097);
    let length = 0;
    while (length < bytes.length) {
      const n = readSync(fd, bytes, length, bytes.length - length, null);
      if (n === 0) break;
      length += n;
    }
    if (length > 4096) return null;
    const a = JSON.parse(bytes.subarray(0, length).toString('utf8'));
    if (!keys(a, ['schemaVersion', 'github', 'npm']) || a.schemaVersion !== 1
        || !keys(a.github, ['start', 'end', 'clones', 'uniqueCloners']) || !keys(a.npm, ['start', 'end', 'downloads'])
        || !period(a.github, 14) || !period(a.npm, 7) || !count(a.github.clones) || !count(a.github.uniqueCloners)
        || !count(a.npm.downloads) || a.github.uniqueCloners > a.github.clones) return null;
    return a;
  } catch { return null; }
  finally { if (fd !== undefined) closeSync(fd); }
}
const fmt = n => String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',');
const activityCaveat = 'These are activity counts, not unique people, installs, customers or adoption. Clone events and downloads can include automation and repeats. Reporting periods differ. This is a dated snapshot, not a live counter.';
const unavailableActivity = 'Activity data unavailable. No verified snapshot was provided; counts are not estimated.';
const sourceHref = a => `https://api.npmjs.org/downloads/point/${a.npm.start}:${a.npm.end}/okproof`;
const activityRows = a => [
  ['GitHub clone events', fmt(a.github.clones), a.github.start, a.github.end],
  ['GitHub unique cloners (GitHub deduplication)', fmt(a.github.uniqueCloners), a.github.start, a.github.end],
  ['npm package downloads', fmt(a.npm.downloads), a.npm.start, a.npm.end],
];
export function activityMarkdown(a) {
  if (!a) return unavailableActivity;
  return ['Verified historical reporting periods (UTC, inclusive).', '', '| Metric | Count | Reporting period (UTC) |', '| --- | ---: | --- |',
    ...activityRows(a).map(([label, value, start, end]) => `| ${label} | ${value} | ${start} to ${end} |`), '',
    `Sources: [GitHub Traffic](https://github.com/okproof/okproof/graphs/traffic) (repository push access required) · [npm downloads API](${sourceHref(a)}).`, '', activityCaveat].join('\n');
}
function activityHTML(a) {
  if (!a) return `<p class="activity-unavailable">${unavailableActivity}</p>`;
  return `<dl class="activity-grid">${activityRows(a).map(([label, value, start, end]) => `<div class="activity-card"><dt>${esc(label)}</dt><dd class="activity-count">${esc(value)}</dd><dd class="activity-period"><time datetime="${start}">${start}</time> to <time datetime="${end}">${end}</time> UTC</dd></div>`).join('')}</dl>
<p class="activity-note">${activityCaveat}</p><p class="activity-note">Sources: <a href="https://github.com/okproof/okproof/graphs/traffic">GitHub Traffic</a> (push access required) · <a href="${esc(sourceHref(a))}">npm downloads API</a></p>`;
}
const ACTIVITY_BLOCK = /<!-- activity:start -->[\s\S]*?<!-- activity:end -->/;
function renderActivityDoc(md, activity) {
  return md.replace(ACTIVITY_BLOCK, `<!-- activity:start -->\n\n${activityMarkdown(activity)}\n\n<!-- activity:end -->`);
}
function enterprisePoster(root, out) {
  const assets = join(root, 'docs', 'assets');
  const path = join(assets, 'enterprise-rollout-poster.png');
  // Only publish the exact named, repository-owned poster after the demo/media lane exists.
  if (!existsSync(path) || !notLink(join(root, 'docs')) || !notLink(assets) || !notLink(path) || !lstatSync(path).isFile() || lstatSync(path).size > 4 * 1024 * 1024) return '';
  copyFileSync(path, join(out, 'enterprise-rollout-poster.png'));
  const video = join(assets, 'enterprise-rollout-demo.mp4');
  const videoLink = existsSync(video) && notLink(video) && lstatSync(video).isFile() ? ` · <a href="${RAW_URL}docs/assets/enterprise-rollout-demo.mp4">Watch the recorded demo (MP4)</a>` : '';
  return `<figure class="enterprise-poster"><img src="enterprise-rollout-poster.png" width="1600" height="900" loading="lazy" decoding="async" alt="Three real runs of the enterprise rollout demo comparing native test execution and okproof’s acceptance gate"><figcaption><a href="${REPO_URL}/tree/main/examples/enterprise-rollout">Read the executable walkthrough and transcript</a>${videoLink}.</figcaption></figure>`;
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
  const activity = readActivity(root);
  const sources = discoverSources(root);
  const outBySrc = new Map(sources.map((s) => [s.src, s.out]));

  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  const available = new Set(['index.html', ...outBySrc.values()]);
  const brand = copyBrand(root, out);
  const homeSections = [
    ['proof-flow', 'How it works'], ['enterprise-demo', 'Recorded example'],
    ['quick-start', 'Quick start'], ['how-it-works', 'Implementation details'],
    ['evidence-levels', 'Evidence levels'], ['agents', 'Use with coding agents'],
    ['activity-title', 'Project activity'], ['links', 'Links'],
  ].map(([id, label]) => ({ id, label }));
  const headerFor = (active, sections) => siteHeader({ active, available, brand, sections });

  // hand-written files: copy, filling in {{version}}
  const siteDir = join(root, 'site');
  if (existsSync(siteDir) && notLink(siteDir)) {
    for (const f of readdirSync(siteDir)) {
      if (f === 'published-version.txt' || f === 'activity-snapshot.json') continue;
      const from = join(siteDir, f);
      if (!notLink(from)) continue;
      if (/\.(html|xml|txt|css|svg)$/.test(f)) {
        let text = readFileSync(from, 'utf8').replace(/\{\{version\}\}/g, publishedVersion);
        if (f === 'index.html') text = text.replace('{{siteHeader}}', headerFor('index.html', homeSections.filter(({ id }) => text.includes('id="' + id + '"')))).replace('{{activity}}', activityHTML(activity)).replace('{{enterprisePoster}}', enterprisePoster(root, out)).replace('{{enterpriseLink}}', outBySrc.get('examples/enterprise-rollout/README.md') ?? `${REPO_URL}/tree/main/examples/enterprise-rollout`);
        writeFileSync(join(out, f), text);
      } else copyFileSync(from, join(out, f));
    }
  }

  // The README links a pinned recording for portable npm rendering. Only
  // use the already-published local poster when its exact recorded bytes match;
  // never redirect a historical image to different evidence.
  const posterFile = join(out, 'enterprise-rollout-poster.png');
  const pinnedPoster = existsSync(posterFile)
    && createHash('sha256').update(readFileSync(posterFile)).digest('hex') === '53125d20e576c5760dad481ff02d3dfe2b6c463d245b4d8135e9b5d35b4c8823';
  const pinnedPosterUrl = 'https://raw.githubusercontent.com/okproof/okproof/3c20994c346181ab4088e844e08b43d23dfe6aa2/docs/assets/enterprise-rollout-poster.png';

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
      sections: [],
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
        if (pinnedPoster && url === pinnedPosterUrl) return 'enterprise-rollout-poster.png';
        if (ANY_SCHEME.test(url)) return /^https:/i.test(url) ? url : null;
        const target = posix.normalize(posix.join(srcDir, url.replace(/&amp;/g, '&')));
        if (target.startsWith('..')) return null;
        return `${RAW_URL}${target}`;
      },
    };
    let md = readFileSync(join(root, src), 'utf8');
    if (src === 'docs/README.md') md = renderActivityDoc(md, activity).replace('<!-- activity:start -->', '').replace('<!-- activity:end -->', '');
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
      header: headerFor(outName, ctx.sections),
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
  if (args.includes('--write-activity-doc')) {
    const activity = readActivity(root);
    if (!activity) throw new Error('Cannot refresh the docs mirror without a valid aggregate snapshot');
    const docs = join(root, 'docs');
    const file = join(docs, 'README.md');
    // Explicit local maintenance command; refuse obvious path redirection and
    // read/write the same bounded file handle. Not a hostile-filesystem sandbox.
    const rootEntry = lstatSync(root), parent = lstatSync(docs);
    if (!rootEntry.isDirectory() || !parent.isDirectory()) {
      throw new Error('Activity mirror requires non-symlink root/docs directories');
    }
    // Open the leaf before checking it, never use a path-based check to authorize
    // a later open. No reads or writes occur until the opened object is validated.
    const fd = openSync(file, constants.O_RDWR | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const same = (x, y) => x.dev === y.dev && x.ino === y.ino;
      const validateOpened = () => {
        const opened = fstatSync(fd), entry = lstatSync(file), currentParent = lstatSync(docs), currentRoot = lstatSync(root);
        if (!opened.isFile() || opened.nlink !== 1 || !entry.isFile() || !same(entry, opened)
            || !currentParent.isDirectory() || !same(parent, currentParent)
            || !currentRoot.isDirectory() || !same(rootEntry, currentRoot)) throw new Error('Activity mirror path changed or has multiple links');
        return opened;
      };
      const opened = validateOpened();
      const bytes = Buffer.alloc(256 * 1024 + 1);
      if (opened.size >= bytes.length) throw new Error('Activity mirror exceeds size limit');
      let length = 0;
      while (length < bytes.length) {
        const n = readSync(fd, bytes, length, bytes.length - length, length);
        if (!n) break;
        length += n;
      }
      if (length >= bytes.length) throw new Error('Activity mirror exceeds size limit');
      const current = bytes.subarray(0, length).toString('utf8');
      if (!ACTIVITY_BLOCK.test(current)) throw new Error('Missing activity mirror markers');
      const updated = Buffer.from(renderActivityDoc(current, activity));
      if (updated.length >= bytes.length) throw new Error('Activity mirror exceeds size limit');
      if (!updated.equals(bytes.subarray(0, length))) {
        const current = validateOpened();
        if (current.size !== opened.size || current.mtimeMs !== opened.mtimeMs || current.ctimeMs !== opened.ctimeMs) {
          throw new Error('Activity mirror changed while reading');
        }
        let written = 0;
        while (written < updated.length) {
          const n = writeSync(fd, updated, written, updated.length - written, written);
          if (!n) throw new Error('Could not write activity mirror');
          written += n;
        }
        ftruncateSync(fd, written);
      }
    } finally { closeSync(fd); }
    console.log('Refreshed docs activity mirror from reviewed aggregate');
    process.exit(0);
  }
  const { out, pages } = buildSite({ root, out: opt('--out') ?? join(resolve(root), '_site') });
  console.log(`Built ${pages.length} pages into ${out}`);
}
