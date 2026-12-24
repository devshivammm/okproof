import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { cleanEnv } from './helpers/clean-env.js';

const repo = process.cwd();
function run(cwd: string, command: string, args: string[], input?: string): string {
  const r = spawnSync(command, args, { cwd, input, encoding: 'utf8', timeout: 90_000,
    env: cleanEnv({ NODE_TEST_CONTEXT: undefined }), shell: process.platform === 'win32' && command === 'npm' });
  assert.ifError(r.error);
  assert.equal(r.status, 0, r.stdout + r.stderr);
  return r.stdout;
}

const expectedIndexLinks = [
  "https://okproof.github.io/okproof/reference.html#use-with-coding-agents",
  "https://okproof.github.io/okproof/review-findings.html",
];

function checkIndexLinks(indexLine: string): void {
  const destinations = Array.from(indexLine.matchAll(/\]\(([^)]+)\)/g), (match) => match[1]);
  assert.deepEqual(destinations, expectedIndexLinks, 'short index contains exactly the documented link targets');
}

test('short inventory index requires the exact documented link destinations', () => {
  const line = expectedIndexLinks.map((url, i) => `[page ${i + 1}](${url})`).join(' ');
  checkIndexLinks(line);
  assert.throws(() => checkIndexLinks(line.replace('#use-with-coding-agents', '#use-with-coding-agents-notes')));
  assert.throws(() => checkIndexLinks(line.replace('review-findings.html', 'review-findings.html?view=summary')));
  assert.throws(() => checkIndexLinks(line + ' [extra](https://example.invalid/notes)'));
});

test('homepage and short agent index list the actual packed MCP tools', { timeout: 240_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'okproof-mcp-site-inventory-'));
  try {
    const consumer = join(dir, 'consumer');
    mkdirSync(consumer);
    writeFileSync(join(consumer, 'package.json'), '{"name":"neutral-inventory","private":true,"version":"1.0.0"}');
    const tar = join(dir, run(repo, 'npm', ['pack', '--ignore-scripts', '--silent', '--pack-destination', dir]).trim());
    run(consumer, 'npm', ['install', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', tar]);
    const cli = join(consumer, 'node_modules', 'okproof', 'dist', 'src', 'cli.js');
    const requests = [
      { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } },
      { jsonrpc: '2.0', method: 'notifications/initialized' },
      { jsonrpc: '2.0', id: 2, method: 'tools/list' },
    ].map((r) => JSON.stringify(r)).join('\n') + '\n';
    const list = run(consumer, process.execPath, [cli, 'mcp'], requests).trim().split('\n').map((l) => JSON.parse(l)).find((r) => r.id === 2);
    assert.ok(list?.result?.tools);
    const actual = list.result.tools.map((tool: { name: string }) => tool.name).sort();
    assert.equal(actual.length, 8);
    const out = join(dir, 'site');
    run(repo, process.execPath, [join(repo, 'scripts', 'build-site.mjs'), '--root', repo, '--out', out]);
    const pages = readdirSync(out).filter((name) => name.endsWith('.html'));
    const indexablePages = pages.filter((name) => name !== '404.html');
    assert.ok(indexablePages.length >= 65, `expected at least the current 65 indexable pages, found ${indexablePages.length}`);
    assert.ok(pages.includes('404.html'));
    const home = readFileSync(join(out, 'index.html'), 'utf8');
    const agentSection = /<h2 id="agents">[\s\S]*?(?=<h2|<\/main>)/.exec(home)?.[0] ?? '';
    const listed = [...agentSection.matchAll(/<code>(okproof_[a-z_]+)<\/code>/g)].map((m) => m[1]).sort();
    assert.deepEqual(listed, actual, 'homepage enumerates every actual tool and no nonexistent tools');
    const index = readFileSync(join(out, 'llms.txt'), 'utf8');
    const indexLine = /^- \[MCP tools for agents\].*$/m.exec(index)?.[0] ?? '';
    assert.deepEqual([...indexLine.matchAll(/`(okproof_[a-z_]+)`/g)].map((m) => m[1]).sort(), actual, 'short index enumerates actual tools');
    assert.equal(index, readFileSync(join(repo, 'llms.txt'), 'utf8'));
    assert.match(agentSection, /href="reference\.html#use-with-coding-agents"/);
    checkIndexLinks(indexLine);
    assert.match(readFileSync(join(out, 'reference.html'), 'utf8'), /id="use-with-coding-agents"/);
    assert.match(agentSection, /href="review-findings\.html"/);
    assert.ok(pages.includes('review-findings.html'));
    assert.match(agentSection, /Reproduction commands require explicit opt-in/);
    assert.match(indexLine, /require explicit permission from both server and caller/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
