import pptxgen from 'pptxgenjs';
import type { PresentationImage } from '../contracts/presentation-image';
import type { DocumentOutput } from '../contracts/message-document';

export interface SlideIllustration {
  readonly kind: 'photo' | 'document' | 'generate' | 'search';
  readonly description: string;
  readonly index?: number;
  readonly caption?: string;
}

export interface Slide {
  readonly title: string;
  readonly bullets: readonly string[];
  readonly illustration?: SlideIllustration;
}

export interface Presentation {
  readonly title: string;
  readonly slides: readonly Slide[];
}

export function requestedSlideCount(text: string): number {
  const expression =
    /([0-9]{1,4}|один|два|три|четыре|пять|шесть|семь|восемь|девять|десять|одиннадцать|двенадцать|тринадцать|четырнадцать)\s+слайд(?:ов|ах|ами|а)?(?=$|[^\p{L}])/iu;
  const value = expression.exec(text)?.[1]?.toLowerCase();
  if (!value) return 6;
  const words = [
    'один',
    'два',
    'три',
    'четыре',
    'пять',
    'шесть',
    'семь',
    'восемь',
    'девять',
    'десять',
    'одиннадцать',
    'двенадцать',
    'тринадцать',
    'четырнадцать',
  ];
  return /^\d/u.test(value) ? Number(value) : words.indexOf(value) + 1;
}

export function parsePresentation(text: string, count: number): Presentation | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text.trim().replace(/^```(?:json)?\s*|\s*```$/giu, ''));
  } catch {
    return;
  }
  if (!value || typeof value !== 'object') return;
  const candidate = value as Presentation;
  function fits(value: unknown, max: number): value is string {
    return (
      typeof value === 'string' &&
      !!value.trim() &&
      [...value].length <= max &&
      !Array.from(value).some((character) => character < ' ' || character === '\x7f') &&
      !value.split(/\s+/u).some((word) => [...word].length > 32)
    );
  }
  if (
    !fits(candidate.title, 72) ||
    !Array.isArray(candidate.slides) ||
    candidate.slides.length !== count
  )
    return;
  for (const slide of candidate.slides) {
    if (
      !slide ||
      !fits(slide.title, 72) ||
      !Array.isArray(slide.bullets) ||
      !slide.bullets.length ||
      slide.bullets.length > (slide.illustration ? 3 : 4) ||
      !slide.bullets.every((bullet: unknown) => fits(bullet, slide.illustration ? 100 : 145))
    )
      return;
    const picture = slide.illustration;
    if (
      picture &&
      (!['photo', 'document', 'generate', 'search'].includes(picture.kind) ||
        !fits(picture.description, 220) ||
        (picture.caption !== undefined && !fits(picture.caption, 75)) ||
        (picture.index !== undefined && (!Number.isInteger(picture.index) || picture.index < 1)))
    )
      return;
  }
  return candidate;
}

export function isPresentationImage(picture: unknown): picture is PresentationImage {
  if (typeof picture !== 'object' || picture === null) return false;
  const { base64, mediaType } = picture as PresentationImage;
  if (
    typeof base64 !== 'string' ||
    base64.length > 2_800_000 ||
    !/^[A-Za-z0-9+/]+={0,2}$/u.test(base64)
  )
    return false;
  const header = Buffer.from(base64.slice(0, 20), 'base64');
  return mediaType === 'image/png'
    ? header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
    : mediaType === 'image/jpeg' && header.subarray(0, 3).equals(Buffer.from([255, 216, 255]));
}

export async function buildPresentation(
  plan: Presentation,
  pictures: ReadonlyMap<number, PresentationImage>,
  sources: ReadonlyMap<number, string> = new Map(),
): Promise<DocumentOutput> {
  const pptx = new pptxgen();
  pptx.layout = 'LAYOUT_WIDE';
  pptx.title = plan.title;
  pptx.author = 'Пенёк';
  for (const [index, item] of plan.slides.entries()) {
    const slide = pptx.addSlide();
    slide.background = { color: 'F6F6F0' };
    slide.addText(item.title, {
      x: 0.75,
      y: 0.5,
      w: 11.8,
      h: 1.25,
      margin: 0,
      fontFace: 'Arial',
      fontSize: 30,
      bold: true,
      color: '16362F',
      valign: 'middle',
    });
    const image = pictures.get(index + 1);
    for (const [row, bullet] of item.bullets.entries()) {
      slide.addText(bullet, {
        x: 0.75,
        y: 2.05 + row * 1.22,
        w: image ? 5.5 : 11.6,
        h: 1.16,
        margin: [0, 0, 0, 13],
        fontFace: 'Arial',
        fontSize: image ? 18 : 23,
        valign: 'top',
        bullet: { indent: 12 },
        color: '202D29',
      });
    }
    if (image) {
      const data = 'data:' + image.mediaType + ';base64,' + image.base64;
      slide.addImage({
        x: 6.55,
        y: 1.92,
        w: 6.02,
        h: 4.44,
        sizing: { type: 'contain', w: 6.02, h: 4.44 },
        data,
        ...(item.illustration && { altText: item.illustration.description }),
      });
      const url = sources.get(index + 1);
      if (url)
        slide.addText('Источник фотографии', {
          x: 6.55,
          y: 7.02,
          w: 6.02,
          h: 0.3,
          align: 'center',
          margin: 0,
          fontSize: 10,
          hyperlink: { url },
        });
      const caption = image.credit ?? item.illustration?.caption;
      if (caption) {
        slide.addText(caption, {
          x: 6.55,
          y: 6.44,
          w: 6.02,
          h: 0.48,
          align: 'center',
          margin: 0,
          color: '415751',
          fontFace: 'Arial',
          fontSize: 12,
        });
      }
    }
  }
  const bytes = await pptx.write({ outputType: 'nodebuffer' });
  if (!Buffer.isBuffer(bytes) || bytes.byteLength > 8 * 1024 * 1024)
    throw new Error('document_output_limit');
  return { name: 'presentation.pptx', bytes };
}
