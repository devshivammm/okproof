// `okproof matrix --results <file|glob>... [--dir d]... [--json] [--html <file>] [--report-only]`
import { errorMessage } from './errors.js';
import { proofDirs, takeSwitch, takeValues } from './args.js';
import { buildMatrix, renderMatrixJson, renderMatrixText, writeMatrixHtml, type MatrixOptions } from './matrix.js';

const USAGE = 'Usage: okproof matrix --results <junit.xml|ctrf.json|glob>... [--dir d]... [--json] [--html <file>] [--report-only]';

export async function runMatrixCommand(list: string[], format: string | undefined, jsonFlag = false, policy: Pick<MatrixOptions, 'minLevel' | 'proofMatchesBase' | 'tagScope' | 'allowQuarantined' | 'strictAssertions'> = {}): Promise<number> {
  try {
    const r = takeValues(list, 'results');
    const d = takeValues(r.rest, 'dir');
    const h = takeValues(d.rest, 'html');
    const ro = takeSwitch(h.rest, 'report-only');
    const json = jsonFlag || ro.rest.includes('--json');
    const others = ro.rest.filter((a) => a !== '--json');
    const unknown = others.find((a) => a.startsWith('--'));
    if (unknown !== undefined) {
      console.error(`Unknown option ${unknown}. ${USAGE}`);
      return 2;
    }
    if (h.values.length > 1) {
      console.error(`--html takes one file. ${USAGE}`);
      return 2;
    }
    if (r.values.length === 0) {
      console.error(`okproof matrix needs --results <junit.xml|ctrf.json|glob>: it reads CI results and runs nothing. ${USAGE}`);
      return 2;
    }
    const incomplete = new Set<string>();
    const reportIncomplete = json ? (line: string) => {
      console.error(line);
      incomplete.add(line);
    } : undefined;
    const m = await buildMatrix({ dirs: proofDirs(d.values, others[0]), results: r.values, format, ...policy, reportIncomplete });
    if (h.values[0] !== undefined) await writeMatrixHtml(h.values[0], m);
    if (json) {
      const warnings = [...m.warnings];
      for (const line of incomplete) if (!warnings.includes(line)) warnings.push(line);
      console.log(renderMatrixJson({ ...m, warnings }));
    }
    else console.log(renderMatrixText(m));
    return ro.on || m.ok ? 0 : 1;
  } catch (e) {
    console.error(errorMessage(e));
    return 2;
  }
}
