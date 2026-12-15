import { vi } from 'vitest';
import type { LocalRecognizer } from '../../src/contracts/voice-message';
import { waveFile, type SpeechClient } from '../../src/speech/openai';
import { peer, type fixture } from './application-response-fixture';

export type App = Awaited<ReturnType<typeof fixture>>;
export const recording = (transcript?: string, id = 22, state = 'done') => ({
  type: 'audio_message',
  audio_message: {
    id,
    owner_id: 41,
    duration: 2,
    link_ogg: 'https://voice.userapi.com/private.ogg',
    ...(transcript !== undefined && { transcript_state: state, transcript }),
  },
});
export function submitVoice(
  app: App,
  transcript?: string,
  caption = '',
  from = 41,
  destination = peer,
) {
  return app.submit(caption, from, undefined, destination, false, undefined, [
    recording(transcript),
  ]);
}
export function mockVoice(text = 'В воскресенье пойдём за малиной.') {
  const synthesize = vi.fn<SpeechClient['synthesize']>(async () => ({
    kind: 'audio',
    wave: waveFile(Buffer.from([0, 0, 1, 0])),
    usage: { input: 11, output: 23, audioOutput: 10 },
  }));
  const transcribe = vi.fn<LocalRecognizer['transcribe']>(async () => ({
    kind: 'transcript',
    text,
    cpuMs: 3,
  }));
  const fetch = vi.fn<typeof globalThis.fetch>(async (_, request) =>
    request?.method === 'POST'
      ? Response.json({ file: 'fake-upload' })
      : new Response('OggSsynthetic'),
  );
  return { transcribe, fetch, synthesize, client: { synthesize } };
}
export function row(app: App, id: number, position = 0) {
  return app.db
    .prepare(
      `SELECT m.id,m.text,v.state,v.transcript_state AS platform,v.recognition,v.decided
 FROM messages m JOIN message_voice_recordings v ON v.message_id=m.id
 WHERE m.chat_id=? AND m.platform_message_id=? AND v.position=?`,
    )
    .get(app.scope.chatId, String(id), position) as
    | {
        id: number;
        text: string;
        state: string;
        platform: string;
        recognition: string | null;
        decided: number;
      }
    | undefined;
}
export const response = (app: App, id: number) =>
  app.sends.find((item) => item.reply_message?.conversation_message_id === id);
export function hideVoice(app: App, id: number, disputed: boolean) {
  const message = row(app, id)!.id;
  app.db
    .prepare(
      "INSERT INTO personal_deletions(code,chat_id,generation,user_id,request_event,requested_at) VALUES('abc',?,?,'vk:41','probe',?)",
    )
    .run(app.scope.chatId, app.scope.generation, Date.now());
  app.db
    .prepare("INSERT INTO personal_hidden_messages(message_id,code,disputed) VALUES(?,'abc',?)")
    .run(message, Number(disputed));
}
