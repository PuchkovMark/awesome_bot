import { expect, test, vi } from 'vitest';
import { parseVkAttachments } from '../src/channels/vk/normalize';
import { vkVoiceMessage } from '../src/channels/vk/voice-message';

const file = {
  id: 8,
  owner_id: 41,
  duration: 5,
  width: 200,
  height: 200,
  link_ogg: 'https://voice.userapi.com/track.ogg',
};
const source = { messageId: '2', userId: 'vk:41', timestamp: 3000, text: '' } as const;
const guard = { signal: new AbortController().signal, isCurrent: () => true };
function stand(attachment: unknown) {
  const fetch = vi.fn<typeof globalThis.fetch>(async () => new Response('OggS'));
  const port = vkVoiceMessage(
    {
      request: async () => ({
        items: [
          {
            peer_id: 41,
            conversation_message_id: 2,
            from_id: 41,
            date: 3,
            text: '',
            attachments: [attachment],
          },
        ],
      }),
    },
    314,
    fetch,
  );
  return { fetch, port };
}
const voice = { reference: '41:8', position: 0, transcript: { state: 'absent' } } as const;

test.each([
  { type: 'video', video: file },
  { type: 'doc', doc: { ...file, ext: 'mp4', type: 6 } },
  { type: 'video_message', video_message: { ...file, preview: 'only' } },
  { type: 'video', video: { ...file, is_video_message: true, has_audio: false } },
  { type: 'audio', audio: file },
  { type: 'audio_message' },
])('кружочек не угадывается по типу, геометрии или превью ($type)', async (attachment) => {
  const { port, fetch } = stand(attachment);
  const parsed = parseVkAttachments([attachment]);
  expect(JSON.stringify(parsed)).not.toContain('https');
  if (attachment.type !== 'audio_message') expect(parsed[0]?.voiceTranscript).toBeUndefined();
  expect(await port.inspect('vk:41', source, voice, guard)).toBeNull();
  expect(await port.download('vk:41', source, voice, guard)).toBeNull();
  expect(fetch).not.toHaveBeenCalled();
});

test('в проверенном голосовом остаётся только ссылка на вложение, длительность и состояние', async () => {
  const attachment = { type: 'audio_message', audio_message: { ...file, transcript_error: 1 } };
  const { port, fetch } = stand(attachment);
  expect(parseVkAttachments([attachment])).toEqual([
    {
      kind: 'audio_message',
      reference: '41:8',
      voiceDurationSeconds: 5,
      voiceTranscript: { state: 'error' },
    },
  ]);
  expect(await port.inspect('vk:41', source, voice, guard)).toEqual({ state: 'error' });
  expect(await port.download('vk:41', source, { ...voice, position: 1 }, guard)).toBeNull();
  expect(
    await port.download('vk:41', { ...source, text: 'Старая подпись' }, voice, guard),
  ).toBeNull();
  expect(await port.download('vk:41', source, voice, guard)).toMatchObject({
    durationSeconds: 5,
    type: 'audio/ogg',
  });
  expect(fetch).toHaveBeenCalledOnce();
});
