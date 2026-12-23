import { fitJpeg, deliveryBytes } from './fit-jpeg';
import { maxMessageImageBytes } from '../contracts/message-image';
import type { GenerateImage, ImageIssue, ImageSizeFailure } from '../contracts/image-generation';

export const imageModel = 'gpt-image-2.6-flare';
export const imageQuality = 'medium';
export const imageTimeoutMs = 65_000;
const maxPhotoBytes = 5 * 1024 * 1024;
const maxResponseBytes = 7 * 1024 * 1024;

async function readBody(response: Response) {
  if (!response.body) return 'response';
  const declared = response.headers.get('content-length');
  if (declared && /^\d+$/u.test(declared) && Number(declared) > maxResponseBytes) {
    await response.body.cancel().catch(() => {});
    return {
      stage: 'declared' as const,
      limit: maxResponseBytes,
      ...(Number.isSafeInteger(Number(declared)) && { bytes: Number(declared) }),
    };
  }
  const stream = response.body.getReader();
  let bytes = 0;
  // Не держим по объекту на каждый фрагмент недоверенного потока.
  const buffer = Buffer.allocUnsafe(maxResponseBytes);
  try {
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done) {
        try {
          const data = JSON.parse(
            new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytes)),
          );
          return data && Array.isArray(data.data) ? { payload: data as ImageResponse } : 'response';
        } catch {
          return 'response';
        }
      }
      bytes += chunk.value.byteLength;
      if (bytes > maxResponseBytes)
        return { stage: 'stream' as const, limit: maxResponseBytes, bytes };
      buffer.set(chunk.value, bytes - chunk.value.byteLength);
    }
  } finally {
    void stream.cancel().catch(() => {});
  }
}

interface ImageResponse {
  data?: readonly { b64_json?: string }[];
  usage?: { input_tokens?: number; output_tokens?: number };
}

export function openAiImageGenerator(
  apiKey: string,
  fetch: typeof globalThis.fetch = globalThis.fetch,
): GenerateImage {
  return async (prompt, size, signal, source) => {
    if (signal.aborted) return { kind: 'rejected', imageIssue: 'cancelled' };
    if (!prompt.trim() || Buffer.byteLength(prompt) > 6000)
      return { kind: 'rejected', imageIssue: 'input' };
    const decoder = await import('sharp').catch(() => undefined);
    if (!decoder) return { kind: 'rejected', imageIssue: 'decoder' };
    if (signal.aborted) return { kind: 'rejected', imageIssue: 'cancelled' };
    let timeout: AbortSignal | undefined;
    let httpStatus: number | undefined;
    let phase: ImageIssue = 'internal';
    const unknown = (imageIssue: ImageIssue, imageSize?: ImageSizeFailure) => ({
      kind: 'unknown' as const,
      imageIssue,
      ...(imageSize && { imageSize }),
      ...(httpStatus !== undefined && { httpStatus }),
    });
    try {
      const params = {
        model: imageModel,
        prompt,
        size,
        n: 1,
        quality: imageQuality,
        output_format: 'jpeg',
        output_compression: 88,
      };
      const headers: Record<string, string> = { Authorization: 'Bearer ' + apiKey };
      let body: FormData | string;
      if (source) {
        if (!source.base64 || source.base64.length > 4 * Math.ceil(maxMessageImageBytes / 3))
          return { kind: 'rejected', imageIssue: 'input' };
        const file = Buffer.from(source.base64, 'base64');
        if (
          file.length > maxMessageImageBytes ||
          file.toString('base64') !== source.base64 ||
          !['image/png', 'image/jpeg', 'image/webp'].includes(source.mediaType)
        )
          return { kind: 'rejected', imageIssue: 'input' };
        body = new FormData();
        for (const [name, value] of Object.entries(params)) body.set(name, String(value));
        body.set(
          'image[]',
          new Blob([file], { type: source.mediaType }),
          'source.' + source.mediaType.slice(6),
        );
      } else {
        headers['Content-Type'] = 'application/json';
        body = JSON.stringify(params);
      }
      timeout = AbortSignal.timeout(imageTimeoutMs);
      phase = 'network';
      const lifetime = AbortSignal.any([signal, timeout]);
      const response = await fetch(
        'https://api.openai.com/v1/images/' + (source ? 'edits' : 'generations'),
        {
          method: 'POST',
          signal: lifetime,
          redirect: 'error',
          headers,
          body,
        },
      );
      if (response.status >= 100 && response.status <= 599) httpStatus = response.status;
      if (!response.ok) {
        await response.body?.cancel().catch(() => {});
        return [400, 401, 403, 404, 429].includes(response.status)
          ? { kind: 'rejected', imageIssue: 'rejected', httpStatus: response.status }
          : unknown('http');
      }
      const bodyRead = await readBody(response);
      lifetime.throwIfAborted();
      if (typeof bodyRead === 'string') return unknown(bodyRead);
      if (bodyRead.stage !== undefined) return unknown('size', bodyRead);
      const data = bodyRead.payload;
      if (signal.aborted) return unknown('cancelled');
      phase = 'image';
      const encoded = data?.data?.length === 1 ? data.data[0]?.b64_json : undefined;
      if (typeof encoded !== 'string') return unknown('response');
      const maxEncoded = Math.ceil(maxPhotoBytes / 3) * 4;
      if (encoded.length > maxEncoded)
        return unknown('size', {
          stage: 'base64',
          limit: maxEncoded,
          bytes: Buffer.byteLength(encoded),
        });
      if (!/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)) return unknown('image');
      const bytes = Buffer.from(encoded, 'base64');
      if (bytes.byteLength > maxPhotoBytes)
        return unknown('size', { stage: 'jpeg', limit: maxPhotoBytes, bytes: bytes.byteLength });
      if (bytes.byteLength < 4 || bytes.toString('base64') !== encoded) return unknown('image');
      const photo = await fitJpeg(decoder.default, bytes, size, lifetime);
      if (!photo.ok)
        return unknown('size', { stage: 'delivery', limit: deliveryBytes, bytes: photo.length });
      lifetime.throwIfAborted();
      const inputTokens = data?.usage?.input_tokens;
      const outputTokens = data?.usage?.output_tokens;
      return {
        kind: 'ready',
        httpStatus: response.status,
        photo: {
          mediaType: 'image/jpeg',
          base64: photo.bytes === bytes ? encoded : photo.bytes.toString('base64'),
        },
        ...(typeof inputTokens === 'number' &&
          Number.isSafeInteger(inputTokens) &&
          inputTokens >= 0 && { inputTokens }),
        ...(typeof outputTokens === 'number' &&
          Number.isSafeInteger(outputTokens) &&
          outputTokens >= 0 && { outputTokens }),
      };
    } catch {
      if (signal.aborted) return unknown('cancelled');
      if (timeout?.aborted) return unknown('timeout');
      return unknown(phase);
    }
  };
}
