import type { FoundPresentationImage } from '../contracts/presentation-image';
import { cleanText, type openPublicPage } from './public-page';
import { publicUrl, type publicResources } from './public-resource';

type Page = Extract<Awaited<ReturnType<typeof openPublicPage>>, { kind: 'ok' }>;

function photoRights(page: Page, image: URL): { credit?: string } | undefined {
  const publisher = new URL(page.url);
  const nasa = (host: string) => host === 'nasa.gov' || host.endsWith('.nasa.gov');
  if (
    nasa(publisher.hostname) &&
    nasa(image.hostname) &&
    !/\b(?:copyrighted|all rights reserved)\b|©/iu.test(page.text)
  ) {
    const credit = /NASA\s*\/\s*JPL(?:-Caltech)?(?:\s*\/\s*Space Science Institute)?/iu.exec(
      page.credit ?? page.text,
    )?.[0];
    if (credit) return { credit: cleanText(credit, 72) };
  }
  if (
    page.license.some((link) => {
      const license = publicUrl(new URL(link, page.url).href);
      return (
        license?.hostname === 'creativecommons.org' &&
        /^\/publicdomain\/(?:zero|mark)\//u.test(license.pathname)
      );
    })
  )
    return {};
}

export async function findPublicImage(
  read: ReturnType<typeof publicResources>,
  page: Page,
  candidate: string | undefined,
  signal: AbortSignal,
): Promise<FoundPresentationImage | undefined> {
  try {
    const origin = page.image && publicUrl(new URL(page.image, page.url).href);
    if (!origin) return;
    const supplied = candidate && publicUrl(candidate);
    const image = supplied && supplied.href === origin.href ? supplied : origin;
    const rights = photoRights(page, image);
    if (!rights) return;
    const result = await read(image.href, {
      signal,
      bytes: 4 * 1024 * 1024,
      types: (type) => /^image\/(?:jpeg|png|webp)(?:;|$)/iu.test(type),
    });
    if (result.kind !== 'ok' || signal.aborted) return;
    const { default: sharp } = await import('sharp');
    const input = sharp(result.body, { limitInputPixels: 20_000_000, failOn: 'error' });
    const properties = await input.metadata();
    if (
      !properties.width ||
      !properties.height ||
      Math.max(properties.width, properties.height) < 350
    )
      return;
    const bytes = await input
      .rotate()
      .resize({ width: 1600, height: 1600, fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 88 })
      .toBuffer();
    if (signal.aborted || bytes.length > 2_000_000) return;
    return {
      kind: 'found',
      mediaType: 'image/jpeg',
      base64: bytes.toString('base64'),
      source: page.url,
      ...rights,
    };
  } catch {
    return;
  }
}
