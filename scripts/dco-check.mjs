// Check actual Git trailers, not matching prose scattered through a commit message.
// DCO is a declaration of contributor consent, not a cryptographic signature.
import { execFileSync } from 'node:child_process';

const git = (...args) => execFileSync('git', args, { encoding: 'utf8' });
try {
  const { BASE, HEAD } = process.env;
  if (![BASE, HEAD].every((s) => /^[0-9a-f]{40}$/.test(s ?? ''))) {
    throw new Error('BASE and HEAD must be exact Git commit SHA-1 identifiers.');
  }
  // Preserve the existing policy: inspect all non-merge commits in the PR range.
  const commits = git('rev-list', '--no-merges', BASE + '..' + HEAD).trim().split('\n').filter(Boolean);
  let missing = false;
  for (const sha of commits) {
    const author = git('log', '-1', '--format=%an <%ae>', sha).trimEnd();
    const committer = git('log', '-1', '--format=%cn <%ce>', sha).trimEnd();
    // Git's parser selects the trailer key case-insensitively and normalizes
    // delimiter whitespace and folded continuation. Compare complete identities.
    const values = git('log', '-1', '--format=%(trailers:key=Signed-off-by,valueonly,unfold=true)', sha).split('\n');
    if (!values.includes(author) && !values.includes(committer)) {
      console.log(`::error::Commit ${sha} needs a Signed-off-by trailer matching its author or committer (${author}). Use git commit -s.`);
      missing = true;
    }
  }
  process.exitCode = missing ? 1 : 0;
} catch (error) {
  console.error(`::error::Unable to verify DCO: ${error.message}`);
  process.exitCode = 2;
}
