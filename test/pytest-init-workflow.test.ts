import { test } from 'node:test';
import assert from 'node:assert/strict';
import { workflowFor, workflowsFor } from '../src/init.js';

test('pytest workflow explicitly selects Python and installs dependencies in both test lanes', () => {
  const single = workflowFor('pytest');
  const { tests, gate } = workflowsFor({ runner: 'pytest' });
  for (const workflow of [single, tests]) {
    const setup = workflow.indexOf('uses: actions/setup-python@');
    const python = workflow.indexOf("python-version: '3.12'");
    const install = workflow.indexOf('python -m pip install pytest');
    const requirements = workflow.indexOf('python -m pip install -r requirements.txt');
    const run = workflow.indexOf('python -m pytest --junitxml=junit.xml');
    assert.ok(setup >= 0 && setup < python && python < install && install < requirements && requirements < run);
    assert.match(workflow, /actions\/setup-python@[a-f0-9]{40}/);
    assert.match(workflow, /if test -f requirements\.txt; then/);
    assert.match(workflow, /\[okproof:<id>\]/);
    assert.match(workflow, /okproof_pytest/);
  }
  assert.match(single, /results: junit\.xml/);
  assert.match(tests, /path: \|\n {12}junit\.xml/);
  assert.doesNotMatch(gate, /setup-python|pip install|python -m pytest/);
  assert.match(gate, /runtime: published/);
  assert.doesNotMatch(workflowFor('junit'), /setup-python|pip install pytest/);
});
