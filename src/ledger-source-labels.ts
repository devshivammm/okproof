// Display a concise, deterministic path suffix without merging distinct source folders.
import { basename, dirname, resolve, sep } from 'node:path';

interface Folder {
  parts: string[];
  depth: number;
  local: boolean;
}

function label(folder: Folder): string {
  if (folder.local) return '.';
  return folder.parts.slice(-folder.depth).join('/') || '/';
}

/**
 * Folder identity is the normalized source path, not its display basename.
 * Only collisions expand toward the parent; the usual short labels stay
 * unchanged. All files from the same folder get the same display prefix.
 * Never use the absolute root prefix in a normal label.
 */
export function ledgerSourceLabels(files: string[]): string[] {
  const paths = files.map(file => dirname(resolve(file)));
  const folders = new Map<string, Folder>();
  for (let i = 0; i < files.length; i++) {
    const path = paths[i]!;
    const local = dirname(files[i]!) === '.';
    const existing = folders.get(path);
    if (existing) existing.local ||= local;
    else folders.set(path, { parts: path.split(sep).filter(Boolean), depth: 1, local });
  }
  for (;;) {
    const byLabel = new Map<string, Folder[]>();
    for (const folder of folders.values()) {
      const key = label(folder);
      const group = byLabel.get(key) ?? [];
      group.push(folder);
      byLabel.set(key, group);
    }
    const collisions = [...byLabel.values()].filter(group => group.length > 1);
    if (collisions.length === 0) break;
    let expanded = false;
    for (const group of collisions) for (const folder of group) {
      if (!folder.local && folder.depth < folder.parts.length) {
        folder.depth++;
        expanded = true;
      }
    }
    // Normalized distinct paths are distinguishable by their full segments.
    if (!expanded) throw new Error('Could not distinguish ledger source folders.');
  }
  return files.map((file, i) => {
    const prefix = label(folders.get(paths[i]!)!);
    const name = basename(file);
    return prefix === '.' ? name : prefix.endsWith('/') ? prefix + name : prefix + '/' + name;
  });
}
