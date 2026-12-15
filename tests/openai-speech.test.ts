import { expect, test, vi } from 'vitest';
import { createOpenAiSpeech, synthesisModel } from '../src/speech/openai';

class Realtime extends EventTarget {
  readonly send = vi.fn<(message: string) => void>();
  readonly close = vi.fn();
  message(event: object) {
    this.dispatchEvent(new MessageEvent('message', { data: JSON.stringify(event) }));
  }
}

test.each(['completed', 'incomplete'])(
  'Realtime сверяет полноту звука и фактический расход (%s)',
  async (status) => {
    const ws = new Realtime();
    const connect = vi.fn(() => ws as unknown as WebSocket);
    const client = createOpenAiSpeech('test-openai', { connect });
    const request = client.synthesize('Сколько будет дважды четыре?', new AbortController().signal);
    ws.dispatchEvent(new Event('open'));
    expect(connect).toHaveBeenCalledWith(
      'wss://api.openai.com/v1/realtime?model=' + synthesisModel,
      { Authorization: 'Bearer test-openai' },
    );
    expect(JSON.parse(ws.send.mock.calls[0]![0])).toMatchObject({
      type: 'response.create',
      response: {
        conversation: 'none',
        input: [
          { role: 'user', content: [{ type: 'input_text', text: 'Сколько будет дважды четыре?' }] },
        ],
        output_modalities: ['audio'],
      },
    });
    ws.message({ type: 'response.created', response: { id: 'r1' } });
    ws.message({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AAABAA==' });
    ws.message({ type: 'response.output_audio.done', response_id: 'r1' });
    ws.message({
      type: 'response.done',
      response: {
        id: 'r1',
        status,
        usage: { input_tokens: 70, output_tokens: 23, output_token_details: { audio_tokens: 19 } },
      },
    });
    const result = await request;
    expect(result).toMatchObject({
      kind: status === 'completed' ? 'audio' : 'failed',
      usage: { input: 70, output: 23, audioOutput: 19 },
    });
    if (result.kind === 'audio') {
      expect(result.wave.subarray(0, 4).toString()).toBe('RIFF');
      expect(result.wave.readUInt32LE(24)).toBe(24_000);
      expect(result.wave.readUInt32LE(40)).toBe(4);
    }
    expect(ws.close).toHaveBeenCalledOnce();
  },
);

test('отмена сокета исключает публикацию частичной записи', async () => {
  const ws = new Realtime();
  const client = createOpenAiSpeech('test-openai', { connect: () => ws as unknown as WebSocket });
  const controller = new AbortController();
  const request = client.synthesize('Доброе утро', controller.signal);
  ws.message({ type: 'response.created', response: { id: 'r1' } });
  ws.message({ type: 'response.output_audio.delta', response_id: 'r1', delta: 'AAABAA==' });
  controller.abort();
  expect(await request).toEqual({ kind: 'failed' });
  expect(ws.close).toHaveBeenCalledOnce();
});

test('клиент OpenAI предоставляет только синтез', () => {
  expect(Object.keys(createOpenAiSpeech('synthetic'))).toEqual(['synthesize']);
});
