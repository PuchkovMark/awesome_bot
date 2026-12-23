import type { GeneratedImageSize } from '../contracts/image-generation';
import type sharp from 'sharp';

export const deliveryBytes = 2 * 1024 * 1024;
const limitInputPixels = 1536 * 1024;
const options = { failOn: 'warning', limitInputPixels } as const;

// Один декодированный кадр за раз. Следующая работа не удерживает распакованную копию.
let tail = Promise.resolve();

export async function fitJpeg(
  decode: typeof sharp,
  input: Buffer,
  size: GeneratedImageSize,
  signal: AbortSignal,
) {
  const previous = tail;
  const slot = Promise.withResolvers<void>();
  tail = slot.promise;
  await previous;
  try {
    signal.throwIfAborted();
    const original = decode(input, options);
    const info = await original.metadata();
    if (
      info.format !== 'jpeg' ||
      size !== info.width + 'x' + info.height ||
      (info.pages ?? 1) !== 1
    )
      throw Error('image');
    signal.throwIfAborted();
    // Полный проход декодера обязателен и при выдаче исходных байтов.
    const raw = await original.toColourspace('srgb').raw().toBuffer({ resolveWithObject: true });
    signal.throwIfAborted();
    if (input.length <= deliveryBytes) return { ok: true as const, bytes: input };
    let length = 0;
    for (const quality of [88, 82]) {
      const candidate = await decode(raw.data, { raw: raw.info, limitInputPixels })
        .jpeg({ quality, chromaSubsampling: '4:4:4' })
        .toBuffer();
      signal.throwIfAborted();
      length = candidate.byteLength;
      if (length > deliveryBytes) continue;
      const checked = await decode(candidate, options).raw().toBuffer({ resolveWithObject: true });
      signal.throwIfAborted();
      if (checked.info.width !== info.width || checked.info.height !== info.height)
        throw Error('image');
      return { ok: true as const, bytes: candidate };
    }
    return { ok: false as const, length };
  } finally {
    slot.resolve();
  }
}
