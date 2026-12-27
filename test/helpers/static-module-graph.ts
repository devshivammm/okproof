// Maintainer-only graph of emitted static ESM imports and re-exports. Type-only
// declarations have already been erased by the compiler. Dynamic import() is
// intentionally outside the static module-initialization graph.
import { API } from 'typescript/sync';
import { isExportDeclaration, isImportDeclaration, isStringLiteral } from 'typescript/ast';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';

export type Graph = Map<string, Set<string>>;

export function staticSpecifiers(api: API, filename: string, text: string): string[] {
  const lease = api.createSourceFile(filename, text);
  try {
    return lease.sourceFile.statements.flatMap(statement => {
      if (!isImportDeclaration(statement) && !isExportDeclaration(statement)) return [];
      const specifier = statement.moduleSpecifier;
      return specifier && isStringLiteral(specifier) && /^\.\.?\//.test(specifier.text)
        ? [specifier.text] : [];
    });
  } finally {
    lease.dispose();
  }
}

export function readModuleGraph(directory: string): Graph {
  const root = resolve(directory);
  const api = new API();
  const paths: string[] = [];
  function walk(dir: string) {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (entry.isFile() && entry.name.endsWith('.js')) paths.push(path);
    }
  }
  const key = (path: string) => relative(root, path).split(sep).join('/');
  try {
    walk(root);
    const graph: Graph = new Map(paths.map(path => [key(path), new Set()]));
    for (const path of paths) {
      for (const specifier of staticSpecifiers(api, path, readFileSync(path, 'utf8'))) {
        const dependency = key(resolve(dirname(path), specifier));
        if (graph.has(dependency)) graph.get(key(path))!.add(dependency);
      }
    }
    return graph;
  } finally {
    api.close();
  }
}

/** Tarjan components; report every edge internal to a strongly connected
 * component, including self-loops. An edge added within previously cyclic
 * modules is still new debt, not hidden by a component-level exemption. */
export function cyclicEdges(graph: Graph): string[] {
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const component = new Map<string, number>();
  const stack: string[] = [];
  const active = new Set<string>();
  let next = 0;
  let components = 0;
  function visit(node: string) {
    const id = next++;
    index.set(node, id);
    low.set(node, id);
    stack.push(node);
    active.add(node);
    for (const dep of graph.get(node) ?? []) {
      if (!graph.has(dep)) continue;
      if (!index.has(dep)) {
        visit(dep);
        low.set(node, Math.min(low.get(node)!, low.get(dep)!));
      } else if (active.has(dep)) {
        low.set(node, Math.min(low.get(node)!, index.get(dep)!));
      }
    }
    if (low.get(node) === id) {
      for (;;) {
        const member = stack.pop()!;
        active.delete(member);
        component.set(member, components);
        if (member === node) break;
      }
      components++;
    }
  }
  for (const node of graph.keys()) if (!index.has(node)) visit(node);
  return [...graph].flatMap(([node, deps]) =>
    [...deps].filter(dep => component.get(dep) === component.get(node))
      .map(dep => node + ' -> ' + dep)).sort();
}
