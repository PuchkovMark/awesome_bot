import { foundPhotoMaxSide } from '../contracts/photo-order';
import type { FoundPresentationImage } from '../contracts/presentation-image';
import { cleanText, openPublicPage } from './public-page';
import { publicUrl, type publicResources } from './public-resource';
import type { SearchCandidate } from './types';

type Reader = ReturnType<typeof publicResources>;
const imageType = (type: string) => /^image\/(?:jpeg|png|webp)(?:;|$)/iu.test(type);

export interface WebImageCandidate extends SearchCandidate {
  readonly imageUrl: string;
  readonly width: number;
  readonly height: number;
  readonly photo: FoundPresentationImage;
}

async function loadImage(read: Reader, url: URL, signal: AbortSignal) {
  const resource = await read(url.href, { signal, bytes: 4 * 1024 * 1024, types: imageType });
  if (resource.kind !== 'ok' || !imageType(resource.type) || signal.aborted) return;
  const { default: sharp } = await import('sharp');
  const input = sharp(resource.body, { limitInputPixels: 20_000_000, failOn: 'error' });
  const properties = await input.metadata();
  if (
    !properties.width ||
    !properties.height ||
    !['jpeg', 'png', 'webp'].includes(properties.format ?? '')
  )
    return;
  const bytes = await input
    .rotate()
    .resize({
      width: foundPhotoMaxSide,
      height: foundPhotoMaxSide,
      fit: 'inside',
      withoutEnlargement: true,
    })
    .jpeg({ quality: 88 })
    .toBuffer();
  if (signal.aborted || bytes.length > 2_000_000) return;
  return {
    imageUrl: resource.url,
    width: properties.width,
    height: properties.height,
    base64: bytes.toString('base64'),
  };
}

export async function findPublicImage(
  read: Reader,
  candidate: SearchCandidate,
  signal: AbortSignal,
  current: () => boolean = () => !signal.aborted,
): Promise<WebImageCandidate | undefined> {
  try {
    const source = publicUrl(candidate.url);
    const target = publicUrl(candidate.imageUrl || candidate.url);
    if (!target) return;
    let image = await loadImage(read, target, signal);
    if (signal.aborted || (!image && candidate.imageUrl)) return;
    const page =
      source && (!image || source.href !== target.href)
        ? await openPublicPage(read, source.href, signal).catch(() => undefined)
        : undefined;
    if (page?.kind === 'ok' && !image && page.image && URL.canParse(page.image, page.url)) {
      const fromPage = publicUrl(new URL(page.image, page.url).href);
      if (fromPage) image = await loadImage(read, fromPage, signal);
    }
    if (!image || !current()) return;
    const url = page?.kind === 'ok' ? page.url : image.imageUrl;
    const title = cleanText(candidate.title || (page?.kind === 'ok' ? page.title : ''), 120);
    const nasa = (url: string) => /(?:^|\.)nasa\.gov$/iu.test(new URL(url).hostname);
    const credit =
      page?.kind === 'ok' && nasa(page.url) && nasa(image.imageUrl)
        ? /NASA\s*\/\s*JPL(?:-Caltech)?(?:\s*\/\s*Space Science Institute)?/iu.exec(
            page.credit ?? page.text,
          )?.[0]
        : undefined;
    return {
      url,
      title,
      excerpt: cleanText(candidate.excerpt, 260),
      imageUrl: image.imageUrl,
      width: image.width,
      height: image.height,
      photo: {
        kind: 'found',
        mediaType: 'image/jpeg',
        base64: image.base64,
        source: url,
        ...(credit && { credit }),
      },
    };
  } catch {
    return;
  }
}

export type ImageChoice = (
  query: string,
  images: readonly WebImageCandidate[],
  signal: AbortSignal,
) => Promise<number | 'limit' | 'cancelled' | 'selection_unavailable'>;

function subjectWords(text: string) {
  return (text.toLowerCase().match(/[\p{L}\p{N}]{3,}/gu) ?? [])
    .filter(
      (word) => !/^(?:фото|изображени|картинк|снимок|снимк|планет|image|photo|picture)/u.test(word),
    )
    .map((word) => word.replace(/[аяыиеуё]$/u, ''));
}

export async function chooseImage(
  query: string,
  images: readonly WebImageCandidate[],
  choose: ImageChoice | undefined,
  signal: AbortSignal,
) {
  const words = subjectWords(query);
  const only = images.length === 1 ? images[0] : undefined;
  if (only && subjectWords(only.title).some((word) => words.includes(word))) return only;
  if (!choose) return 'selection_unavailable' as const;
  const number = await choose(query, images, signal);
  return typeof number === 'number' ? images[number - 1] : number;
}
