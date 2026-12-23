import { expect, test } from 'vitest';
import sharp from 'sharp';
import { fitJpeg, deliveryBytes } from '../src/images/fit-jpeg';
import { openAiImageGenerator } from '../src/images/openai';

const mib = 1024 * 1024;
function noise(width: number, saturated = false) {
  let x = 42;
  const data = Buffer.alloc(width * 1024 * 3);
  for (let i = 0; i < data.length; i++) {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    data[i] = saturated ? (x >>> 31) * 255 : x >>> 24;
  }
  return sharp(data, { raw: { width, height: 1024, channels: 3 } })
    .jpeg({ quality: 100, chromaSubsampling: '4:4:4' })
    .toBuffer();
}

function withComments(jpeg: Buffer, length: number) {
  const result = [jpeg.subarray(0, 2)];
  for (let needed = length - jpeg.length; needed > 0;) {
    const count = Math.min(needed, 60000);
    const comment = Buffer.alloc(count, 32);
    comment.writeUInt16BE(0xfffe);
    comment.writeUInt16BE(count - 2, 2);
    result.push(comment);
    needed -= count;
  }
  return Buffer.concat([...result, jpeg.subarray(2)]);
}

test('ровно 2 МиБ без изменений, байтом больше и ровно 5 МиБ перекодируются без смены кадра', async () => {
  const input = await sharp({
    create: { width: 1024, height: 1024, channels: 3, background: 'teal' },
  })
    .jpeg()
    .toBuffer();
  for (const length of [deliveryBytes, deliveryBytes + 1, 5 * mib]) {
    const buffer = withComments(input, length);
    const fit = await fitJpeg(sharp, buffer, '1024x1024', new AbortController().signal);
    if (!fit.ok) throw Error('Кадр не поместился');
    expect(fit.bytes === buffer).toBe(length === deliveryBytes);
    expect(fit.bytes.length).toBeLessThanOrEqual(deliveryBytes);
    expect(await sharp(fit.bytes).metadata()).toMatchObject({
      width: 1024,
      height: 1024,
      format: 'jpeg',
    });
  }
  const truncated = input.subarray(0, input.length - 32);
  await expect(
    fitJpeg(sharp, truncated, '1024x1024', new AbortController().signal),
  ).rejects.toThrow();
}, 60000);

test.each([1024, 1536] as const)(
  'кадр %i с зерном 42 получает первую подходящую копию',
  async (width) => {
    const input = await noise(width);
    expect(input.length).toBeGreaterThan(deliveryBytes);
    const expected = await sharp(input)
      .jpeg({ quality: width === 1024 ? 88 : 82, chromaSubsampling: '4:4:4' })
      .toBuffer();
    let attempts = 0;
    const generate = openAiImageGenerator('synthetic', async () => {
      attempts++;
      return Response.json({
        data: [{ b64_json: input.toString('base64') }],
        usage: { input_tokens: 21, output_tokens: 622 },
      });
    });
    const result = await generate(
      'маяк',
      width === 1024 ? '1024x1024' : '1536x1024',
      new AbortController().signal,
    );
    expect(attempts).toBe(1);
    if (result.kind !== 'ready') throw Error(JSON.stringify(result));
    const actual = Buffer.from(result.photo.base64, 'base64');
    expect(actual.length).toBeLessThanOrEqual(deliveryBytes);
    expect(actual.equals(expected)).toBe(true);
    expect(result.inputTokens).toBe(21);
    expect(result.outputTokens).toBe(622);
  },
  60000,
);

test('второй кадр ждёт первого, отмена во время ожидания исключает его декодирование', async () => {
  const abort = new AbortController();
  const source = await noise(1024);
  const first = fitJpeg(sharp, source, '1024x1024', new AbortController().signal);
  const second = fitJpeg(sharp, Buffer.from('bad'), '1024x1024', abort.signal);
  abort.abort();
  await expect(first).resolves.toMatchObject({ ok: true });
  await expect(second).rejects.toMatchObject({ name: 'AbortError' });
  const high = await noise(1536, true);
  const result = await fitJpeg(sharp, high, '1536x1024', new AbortController().signal);
  expect(result.ok).toBe(false);
}, 60000);
