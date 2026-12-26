// Separate oracle for these implementations. It compares membership and
// uniqueness against predeclared outputs without requiring iteration order.
import { normalize } from './implementation.mjs';

const cases = [
  { input: [' ALPHA ', 'Beta', 'alpha'], expected: ['alpha', 'beta'] },
  { input: [' Zeta', 'blue ', 'BLUE', ' zeta ', 'Ant'], expected: ['zeta', 'blue', 'ant'] },
  { input: [], expected: [] },
];
const observations = cases.map(({ input, expected }) => {
  const actual = normalize(input);
  const matches = Array.isArray(actual) && actual.length === expected.length && expected.every((label) => actual.includes(label));
  return { input, expected, actual, matches };
});
console.log(JSON.stringify({ matches: observations.every((caseResult) => caseResult.matches), observations }));
