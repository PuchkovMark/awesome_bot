import { readFileSync, readdirSync } from 'node:fs';
import { extname, join } from 'node:path';

interface SiteFile {
  readonly body: Buffer;
  readonly contentType: string;
}

export type CabinetSite = ReadonlyMap<string, SiteFile>;

const contentTypes = new Map([
  ['.js', 'text/javascript; charset=utf-8'],
  ['.css', 'text/css; charset=utf-8'],
  ['.svg', 'image/svg+xml'],
  ['.png', 'image/png'],
  ['.woff2', 'font/woff2'],
]);

/** HTTP-пути выбирают только готовые ресурсы выпуска. */
export function loadCabinetSite(directory: string): CabinetSite {
  const page = {
    body: readFileSync(join(directory, 'index.html')),
    contentType: 'text/html; charset=utf-8',
  };
  const files = new Map(['/', '/auth/return', '/mini'].map((path) => [path, page] as const));
  const assets = join(directory, 'assets');
  for (const entry of readdirSync(assets, { withFileTypes: true })) {
    const contentType = contentTypes.get(extname(entry.name));
    if (entry.isFile() && !entry.name.startsWith('.') && contentType) {
      files.set('/assets/' + entry.name, {
        body: readFileSync(join(assets, entry.name)),
        contentType,
      });
    }
  }
  return files;
}
