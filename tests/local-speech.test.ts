import { expect, test, vi } from 'vitest';
import { maxRecordingBytes, type RecordingAudio } from '../src/contracts/voice-message';
import { createLocalRecognizer, type SpeechProcess } from '../src/speech/local';

const signal = new AbortController().signal;
const ogg = (size = 36): RecordingAudio => {
  const bytes = Buffer.alloc(size);
  bytes.write('OggS');
  bytes[5] = 6;
  bytes[26] = 1;
  bytes[27] = 8;
  bytes.write('OpusHead', 28);
  return { type: 'audio/ogg', durationSeconds: 1, bytes };
};
const mp3 = (): RecordingAudio => {
  const bytes = Buffer.alloc(417);
  bytes.writeUInt32BE(0xfffb9000);
  return { type: 'audio/mpeg', durationSeconds: 1, bytes };
};
const failure = { kind: 'failed' };
const pcm = (seconds: number) => Buffer.alloc(Math.round(seconds * 32000), 1);
const result = Buffer.from('90\nПенёк, что решили?');
test.each([ogg(), mp3()])(
  'локальный процесс принимает только байты $type и фиксированные операции',
  async (audio) => {
    const process = vi
      .fn<SpeechProcess>()
      .mockResolvedValueOnce(pcm(1))
      .mockResolvedValueOnce(result);
    const client = createLocalRecognizer('base', process);
    expect(await client.transcribe(audio, signal)).toEqual({
      kind: 'transcript',
      text: 'Пенёк, что решили?',
      cpuMs: 90,
    });
    expect(process.mock.calls.map(([op]) => op)).toEqual([
      audio.type === 'audio/ogg' ? 'ogg' : 'mp3',
      'base',
    ]);
    expect(await client.transcribe({ ...audio, bytes: audio.bytes.slice(0, -1) }, signal)).toEqual(
      failure,
    );
    expect(
      await createLocalRecognizer('../path' as 'base', process).transcribe(audio, signal),
    ).toEqual(failure);
    expect(process).toHaveBeenCalledTimes(2);
  },
);

test('проверяет длительность до и после декодирования, обрыв и предел PCM', async () => {
  for (const seconds of [119.99, 120, 120.01]) {
    const process = vi
      .fn<SpeechProcess>()
      .mockResolvedValueOnce(pcm(seconds))
      .mockResolvedValueOnce(result);
    const client = createLocalRecognizer('small', process);
    expect((await client.transcribe({ ...ogg(), durationSeconds: seconds }, signal)).kind).toBe(
      seconds <= 120 ? 'transcript' : 'failed',
    );
    if (seconds > 120) expect(process).not.toHaveBeenCalled();
  }
  for (const decoded of [pcm(120.01), pcm(105), Buffer.alloc(3840000), null]) {
    const process = vi.fn<SpeechProcess>(async () => decoded);
    expect(
      await createLocalRecognizer('base', process).transcribe(
        { ...ogg(), durationSeconds: 120 },
        signal,
      ),
    ).toEqual(failure);
    expect(process).toHaveBeenCalledOnce();
  }
});

test('предел сжатых данных и повреждение последнего фрейма', async () => {
  for (const length of [maxRecordingBytes - 1, maxRecordingBytes, maxRecordingBytes + 1]) {
    const partial = length - 417 - 10;
    const bytes = Buffer.concat([
      Buffer.from([
        73,
        68,
        51,
        4,
        0,
        0,
        (partial >> 21) & 127,
        (partial >> 14) & 127,
        (partial >> 7) & 127,
        partial & 127,
      ]),
      Buffer.alloc(partial),
      mp3().bytes,
    ]);
    const process = vi
      .fn<SpeechProcess>()
      .mockResolvedValueOnce(pcm(1))
      .mockResolvedValueOnce(result);
    const audio = { ...mp3(), bytes };
    const client = createLocalRecognizer('base', process);
    expect((await client.transcribe(audio, signal)).kind).toBe(
      length <= maxRecordingBytes ? 'transcript' : 'failed',
    );
    expect(await client.transcribe({ ...audio, bytes: bytes.subarray(0, -1) }, signal)).toEqual(
      failure,
    );
    if (length > maxRecordingBytes) expect(process).not.toHaveBeenCalled();
  }
});

test('отмена и занятый процесс закрывают повторную обработку', async () => {
  const controller = new AbortController();
  const gate = Promise.withResolvers<Buffer>();
  const process = vi.fn<SpeechProcess>(() => gate.promise);
  const client = createLocalRecognizer('base', process);
  const work = client.transcribe(ogg(), controller.signal);
  expect(await client.transcribe(mp3(), signal)).toEqual(failure);
  controller.abort();
  gate.resolve(pcm(1));
  expect(await work).toEqual(failure);
  expect(process).toHaveBeenCalledOnce();
});
