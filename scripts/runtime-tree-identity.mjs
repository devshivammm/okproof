import { createHash } from 'node:crypto';
import { readFileSync, readdirSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';

const digest = (value) => createHash('sha256').update(value).digest('hex');

/** Byte identity of runtime files shipped next to the compiled entry point. */
export function runtimeTreeIdentity(cli) {
  if (basename(cli) !== 'cli.js') throw new Error('Pass the compiled okproof cli.js entry point.');
  const files = [];
  function visit(dir, prefix = '') {
    const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0);
    for (const entry of entries) {
      const path = join(dir, entry.name);
      const name = prefix + entry.name;
      if (entry.isDirectory()) visit(path, name + '/');
      else if (!entry.isFile()) throw new Error('Runtime tree contains a non-regular entry.');
      else if (/\.(?:[cm]?js|json|wasm)$/.test(name)) files.push([name, digest(readFileSync(path))]);
    }
  }
  visit(dirname(cli));
  if (!files.some(([path]) => path === 'cli.js')) throw new Error('Runtime tree does not contain cli.js.');
  return { scope: 'compiled-runtime-files-v1', files: files.length, sha256: digest(JSON.stringify(files)) };
}
