// `okproof review [--base <ref>] --results <file|glob>... [--dir d]... [--json] [--md]`
import { errorMessage } from './errors.js';
import { proofDirs, takeValues } from './args.js';
import { buildReview, buildReviewMarkdown, type ReviewOptions } from './review.js';

export async function runReviewCommand(list: string[], format: string | undefined, jsonFlag = false, policy: Pick<ReviewOptions, 'minLevel' | 'proofMatchesBase' | 'tagScope' | 'allowQuarantined' | 'strictAssertions'> = {}): Promise<number> {
  try {
    const r = takeValues(list, 'results');
    const b = takeValues(r.rest, 'base');
    const d = takeValues(b.rest, 'dir');
    const json = jsonFlag || d.rest.includes('--json');
    const positional = d.rest.filter((a) => !a.startsWith('--'))[0];
    if (r.values.length === 0) {
      console.error('okproof review needs --results <junit.xml|ctrf.json|glob>: it reads CI results and runs nothing.');
      return 2;
    }
    const options = { dirs: proofDirs(d.values, positional), results: r.values, base: b.values[0], format, ...policy };
    if (json) console.log(JSON.stringify({ command: 'review', ...await buildReview(options) }));
    else console.log(await buildReviewMarkdown(options));
    return 0;
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
}
