import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';

const source = fileURLToPath(new URL('../scripts/cla-check.mjs', import.meta.url));
const path = existsSync(source) ? source : fileURLToPath(new URL('../../scripts/cla-check.mjs', import.meta.url));
const cla = await import(pathToFileURL(path).href);
const phrase = cla.CLA_PHRASE;
const first = { author: 'newbie', association: 'FIRST_TIME_CONTRIBUTOR' };
const own = (id: unknown, body = phrase) => ({ id, body, user: { login: first.author } });
const summary = (result: unknown) => cla.formatClaSummary(result, 'owner/repo', '12');
// Compare complete Markdown destinations. A matching URL prefix is not a valid locator.
const linkDestinations = (markdown: string) => Array.from(markdown.matchAll(/\]\(([^)]+)\)/g), (m) => m[1]);

test('CLA check reports the exact observed own consent comment ID, not another user or a quote', () => {
  const result = cla.checkCla({ ...first, comments: [
    { ...own(11), user: { login: 'maintainer' } },
    own(12, '> ' + phrase), own(13), own(14),
  ] });
  assert.equal(result.ok, true);
  assert.equal(result.signatureCommentId, 13);
  assert.deepEqual(linkDestinations(summary(result)), ['https://github.com/owner/repo/pull/12#issuecomment-13']);
  assert.match(summary(result), /not a cryptographic signature/);
});

test('CLA check preserves consent policy without inventing a locator for absent or malformed ID', () => {
  for (const id of [undefined, null, -1, 0, 1.5, 'https://other.invalid', Number.MAX_SAFE_INTEGER + 1]) {
    const result = cla.checkCla({ ...first, comments: [own(id)] });
    assert.equal(result.ok, true);
    assert.equal(result.signatureCommentId, undefined);
    assert.doesNotMatch(summary(result), /#issuecomment-/);
    assert.match(summary(result), /comment link unavailable/);
  }
});

test('CLA failure points to actual PR and repository agreement, with rerun instruction', () => {
  const result = cla.checkCla({ ...first, comments: [own(15, 'I agree')] });
  assert.equal(result.ok, false);
  assert.equal(result.signatureCommentId, undefined);
  const text = summary(result);
  assert.deepEqual(linkDestinations(text), [
    'https://github.com/owner/repo/blob/main/CLA.md',
    'https://github.com/owner/repo/pull/12',
  ]);
  assert.match(text, /re-run/i);
  assert.ok(text.includes(phrase));
  assert.doesNotMatch(text, /#issuecomment-/);
});

test('CLA exemption does not pretend to be an observed electronic consent record', () => {
  for (const association of ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR']) {
    const result = cla.checkCla({ ...first, association, comments: [own(16)] });
    assert.equal(result.ok, true);
    assert.equal(result.signatureCommentId, undefined);
    assert.match(summary(result), /no consent comment was verified/i);
  }
});
