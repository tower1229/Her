// Resolve only the version-pinned host functions needed by offline package probes.
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export async function hostExport(dist, prefixes, name, options = {}) {
  const prefixList = Array.isArray(prefixes) ? prefixes : [prefixes];
  const files = fs.readdirSync(dist).filter((n) => prefixList.some((p) => n.startsWith(p)) && /\.(?:mjs|js)$/.test(n));
  for (const file of files) {
    const source = fs.readFileSync(path.join(dist, file), 'utf8');
    if (!source.includes(name)) continue;
    const alias = source.match(new RegExp(`\\b${name} as ([\\w$]+)`))?.[1]
      || source.match(new RegExp(`([\\w$]+) as ${name}\\b`))?.[1];
    const mod = await import(pathToFileURL(path.join(dist, file)).href);
    const resolved = mod[name] || (alias ? mod[alias] : undefined);
    if (typeof resolved === 'function') return resolved;
  }
  if (options.optional) return null;
  throw new Error(`Required host export missing: ${name}`);
}
