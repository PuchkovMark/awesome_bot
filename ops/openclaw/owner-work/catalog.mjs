import { URL } from 'node:url';
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
export const catalogRoot = fileURLToPath(new URL('./catalog/', import.meta.url));
export const sha256 = (value) => createHash('sha256').update(value).digest('hex');
export function reviewedCatalog(root = catalogRoot) {
  const entries = new Map();
  for (const id of readdirSync(root).sort()) {
    if (!/^[a-z][a-z0-9-]{0,40}$/u.test(id)) throw Error('invalid_catalog_id');
    const directory = join(root, id),
      files = readdirSync(directory).sort();
    if (
      lstatSync(directory).isSymbolicLink() ||
      files.join(' ') !== 'manifest.json server.mjs' ||
      files.some((f) => !lstatSync(join(directory, f)).isFile())
    )
      throw Error('invalid_catalog_files');
    const {
      source,
      version,
      sha256: checksum,
      tools,
    } = JSON.parse(readFileSync(join(directory, 'manifest.json'), 'utf8'));
    if (
      typeof source !== 'string' ||
      !source.trim() ||
      typeof version !== 'string' ||
      !/^(?:v?\d+\.\d+\.\d+(?:[-+][A-Za-z0-9.+-]+)?|[a-f0-9]{7,64})$/u.test(version) ||
      ['main', 'latest', 'master'].includes(version) ||
      !Array.isArray(tools) ||
      !tools.length ||
      new Set(tools.map((t) => t.name)).size !== tools.length ||
      tools.some(
        (t) =>
          !/^[A-Za-z0-9_-]{1,64}$/u.test(t.name) || typeof t.right !== 'string' || !t.right.trim(),
      ) ||
      sha256(readFileSync(join(directory, 'server.mjs'))) !== checksum
    )
      throw Error('unreviewed_catalog_entry');
    const view = {
      id,
      source,
      version,
      sha256: checksum,
      tools: tools.map(({ name, right }) => ({ name, right })),
    };
    entries.set(id, { ...view, fingerprint: sha256(JSON.stringify(view)) });
  }
  return entries;
}
