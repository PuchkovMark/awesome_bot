import { maxMessageImageBytes } from '../contracts/message-image';
import type { GenerateImage } from '../contracts/image-generation';

export const imageModel = 'gpt-image-2.6-flare';
export const imageQuality = 'medium';
export const imageTimeoutMs = 65_000;
const maxPhotoBytes = 2 * 1024 * 1024;
const maxResponseBytes = 3 * 1024 * 1024;

async function readBody(response: Response) {
  if (!response.body || Number(response.headers.get('content-length')) > maxResponseBytes) {
    await response.body?.cancel();
    return;
  }
  const stream = response.body.getReader();
  let bytes = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const chunk = await stream.read();
      if (chunk.done)
        return JSON.parse(Buffer.concat(chunks, bytes).toString('utf8')) as ImageResponse;
      bytes += chunk.value.byteLength;
      if (bytes > maxResponseBytes) return;
      chunks.push(chunk.value);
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
    if (signal.aborted || !prompt.trim() || Buffer.byteLength(prompt) > 6000)
      return { kind: 'rejected' };
    const decoder = await import('sharp').catch(() => undefined);
    if (!decoder || signal.aborted) return { kind: 'rejected' };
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
          return { kind: 'rejected' };
        const file = Buffer.from(source.base64, 'base64');
        if (
          file.length > maxMessageImageBytes ||
          file.toString('base64') !== source.base64 ||
          !['image/png', 'image/jpeg', 'image/webp'].includes(source.mediaType)
        )
          return { kind: 'rejected' };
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
      const response = await fetch(
        'https://api.openai.com/v1/images/' + (source ? 'edits' : 'generations'),
        {
          method: 'POST',
          signal: AbortSignal.any([signal, AbortSignal.timeout(imageTimeoutMs)]),
          redirect: 'error',
          headers,
          body,
        },
      );
      if (!response.ok) {
        await response.body?.cancel();
        return {
          kind: [400, 401, 403, 404, 429].includes(response.status) ? 'rejected' : 'unknown',
        };
      }
      const data = await readBody(response);
      const encoded = data?.data?.length === 1 ? data.data[0]?.b64_json : undefined;
      if (
        typeof encoded !== 'string' ||
        encoded.length > Math.ceil(maxPhotoBytes / 3) * 4 ||
        !/^[A-Za-z0-9+/]+={0,2}$/u.test(encoded)
      )
        return { kind: 'unknown' };
      const bytes = Buffer.from(encoded, 'base64');
      if (
        bytes.byteLength > maxPhotoBytes ||
        bytes.byteLength < 4 ||
        bytes.toString('base64') !== encoded
      )
        return { kind: 'unknown' };
      const decoded = decoder.default(bytes, { failOn: 'error', limitInputPixels: 4_194_304 });
      const metadata = await decoded.metadata();
      if (metadata.format !== 'jpeg' || size !== `${metadata.width}x${metadata.height}`)
        return { kind: 'unknown' };
      await decoded.stats();
      if (signal.aborted) return { kind: 'unknown' };
      const inputTokens = data?.usage?.input_tokens;
      const outputTokens = data?.usage?.output_tokens;
      return {
        kind: 'ready',
        photo: { mediaType: 'image/jpeg', base64: encoded },
        ...(typeof inputTokens === 'number' &&
          Number.isSafeInteger(inputTokens) &&
          inputTokens >= 0 && { inputTokens }),
        ...(typeof outputTokens === 'number' &&
          Number.isSafeInteger(outputTokens) &&
          outputTokens >= 0 && { outputTokens }),
      };
    } catch {
      return { kind: 'unknown' };
    }
  };
}
