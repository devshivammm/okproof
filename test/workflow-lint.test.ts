import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const workflow = () => readFileSync('.github/workflows/workflow-lint.yml', 'utf8');

test('workflow lint is scoped to relevant pull requests and uses an unprivileged checkout', () => {
  const source = workflow();
  assert.match(source, /^on:\n  pull_request:\n    paths:\n      - '\.github\/workflows\/\*\*'/m);
  assert.match(source, /- '\.github\/actionlint\.yaml'/);
  assert.match(source, /- '\.github\/actionlint\.yml'/);
  assert.doesNotMatch(source, /pull_request_target|^  push:|^  workflow_run:/m);
  assert.match(source, /^permissions:\n  contents: read\n/m);
  assert.doesNotMatch(source, /\bwrite\s*$/m);
  assert.match(source, /^    runs-on: ubuntu-latest$/m);
  assert.match(source, /uses: actions\/checkout@[a-f0-9]{40}\b/);
  assert.match(source, /persist-credentials: false/);
});

test('workflow lint verifies a pinned official executable archive before extraction and execution', () => {
  const source = workflow();
  const download = source.indexOf('https://github.com/rhysd/actionlint/releases/download/v1.7.12/actionlint_1.7.12_linux_amd64.tar.gz');
  const checksum = source.indexOf('sha256sum --check --strict');
  const extract = source.indexOf('tar -xzf');
  const execute = source.indexOf('"$work/actionlint" -shellcheck= -pyflakes= -no-color');
  assert.ok(download >= 0 && checksum > download && extract > checksum && execute > extract);
  assert.match(source, /8aca8db96f1b94770f1b0d72b6dddcb1ebb8123cb3712530b08cc387b349a3d8/);
  assert.match(source, /set -euo pipefail/);
  assert.match(source, /curl --disable --fail/);
  assert.match(source, /mktemp -d/);
  assert.doesNotMatch(source, /curl[^\n]+\|\s*(?:bash|sh)|releases\/latest|continue-on-error/);
});
