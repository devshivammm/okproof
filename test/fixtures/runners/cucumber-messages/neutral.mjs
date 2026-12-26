import { Given, Before, After, BeforeAll, AfterAll } from '@cucumber/cucumber';
import assert from 'node:assert/strict';
let attempts = 0;
const add = (a, b) => a + b;
Given('a passing arithmetic assertion', function () { assert.equal(add(1, 2), 3); });
Given('a failing arithmetic assertion', function () { assert.equal(add(1, 2), 4); });
Given('an unavailable arithmetic step', function () { return 'skipped'; });
Given('an arithmetic step that succeeds only on retry', function () { attempts++; assert.equal(attempts, 2); });
Given('the arithmetic input {int} is checked', function (value) { assert.equal(add(value, 1), value === 1 ? 2 : 99); });

BeforeAll(function () {});
AfterAll(function () { if (process.env.FAIL_RUN_HOOK === '1') assert.equal(add(1,1), 99); });
Before(function () {});
After({tags:'@hookfail'}, function () { assert.equal(add(2,2), 5); });
