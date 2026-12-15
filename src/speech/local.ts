import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import {
  maxRecordingBytes,
  maxRecordingSeconds,
  type LocalRecognizer,
  type RecordingAudio,
} from '../contracts/voice-message';

export type SpeechOperation = 'ogg' | 'mp3' | 'base' | 'small';
export type SpeechProcess = (
  operation: SpeechOperation,
  bytes: Uint8Array,
  limit: number,
  signal: AbortSignal,
) => Promise<Buffer | null>;

const sampleRate = 16_000;
const pcmLimit = sampleRate * 2 * maxRecordingSeconds;
const worker = '/opt/speech/worker';

const run: SpeechProcess = async (operation, bytes, limit, signal) => {
  if (signal.aborted) return null;
  return new Promise((resolve) => {
    const process = spawn(worker, [operation], {
      cwd: '/opt/speech',
      env: { OMP_NUM_THREADS: '1', OPENBLAS_NUM_THREADS: '1' },
      stdio: ['pipe', 'pipe', 'ignore'],
    });
    const result: Buffer[] = [];
    let size = 0;
    let failed = false;
    function stop() {
      failed = true;
      process.kill('SIGKILL');
    }
    signal.addEventListener('abort', stop, { once: true });
    process.on('error', () => {
      failed = true;
    });
    process.stdin.on('error', stop);
    process.stdout.on('error', stop);
    process.stdout.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size > limit) return stop();
      result.push(chunk);
    });
    process.once('close', (code) => {
      signal.removeEventListener('abort', stop);
      resolve(!failed && code === 0 && !signal.aborted ? Buffer.concat(result, size) : null);
    });
    if (signal.aborted) stop();
    else process.stdin.end(bytes);
  });
};

function oggComplete(bytes: Buffer) {
  let offset = 0;
  let sequence = 0;
  while (offset + 27 <= bytes.length) {
    if (
      bytes.toString('latin1', offset, offset + 4) !== 'OggS' ||
      bytes[offset + 4] !== 0 ||
      bytes.readUInt32LE(offset + 18) !== sequence++
    )
      return false;
    const flags = bytes[offset + 5]!;
    const segments = bytes[offset + 26]!;
    const start = offset + 27 + segments;
    if (
      start > bytes.length ||
      (offset === 0 && (!(flags & 2) || bytes.toString('latin1', start, start + 8) !== 'OpusHead'))
    )
      return false;
    offset = start + bytes.subarray(offset + 27, start).reduce((a, b) => a + b, 0);
    if (flags & 4) return offset === bytes.length;
  }
  return false;
}

function mp3Complete(bytes: Buffer) {
  let offset = 0;
  if (bytes.toString('latin1', 0, 3) === 'ID3') {
    if (bytes.length < 10 || bytes.subarray(6, 10).some((b) => b >= 128)) return false;
    offset = 10 + bytes.subarray(6, 10).reduce((a, b) => a * 128 + b, 0);
  }
  const first = offset;
  let frames = 0;
  let gapless: { frames: number; length: number; padding: number } | undefined;
  while (offset + 4 <= bytes.length) {
    if (offset + 128 === bytes.length && bytes.toString('latin1', offset, offset + 3) === 'TAG') {
      offset += 128;
      break;
    }
    const h = bytes.readUInt32BE(offset);
    const v = (h >>> 19) & 3;
    if (h >>> 21 !== 2047 || v === 1 || ((h >>> 17) & 3) !== 1) return false;
    const bitrate = (
      v === 3
        ? [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320]
        : [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160]
    )[(h >>> 12) & 15];
    const hz = [44100, 48000, 32000][(h >>> 10) & 3];
    if (!hz || !bitrate) return false;
    const frequency = hz / (v === 3 ? 1 : v === 2 ? 2 : 4);
    const size = Math.floor(((v === 3 ? 144000 : 72000) * bitrate) / frequency) + ((h >>> 9) & 1);
    // При потоковом чтении ffmpeg не всегда знает, что кадр последний.
    // Исключаем только явно объявленное заполнение Xing/LAME при подтверждённой длине потока.
    if (offset === first && offset + size <= bytes.length) {
      const mono = ((h >>> 6) & 3) === 3;
      const x = offset + 4 + (v === 3 ? (mono ? 17 : 32) : mono ? 9 : 17);
      const encoder = x + 120;
      if (
        encoder + 24 <= offset + size &&
        ['Info', 'Xing'].includes(bytes.toString('ascii', x, x + 4)) &&
        bytes.readUInt32BE(x + 4) === 15 &&
        /^(?:LAME|Lavc|Lavf)/u.test(bytes.toString('ascii', encoder, encoder + 4))
      ) {
        const count = bytes.readUInt32BE(x + 8);
        if (bytes.readUInt32BE(x + 12) !== bytes.length - first) return false;
        const delay = bytes.readUIntBE(encoder + 21, 3) >>> 12;
        const padding = bytes.readUIntBE(encoder + 21, 3) & 4095;
        const samples = count * (v === 3 ? 1152 : 576) - delay - padding;
        if (samples <= 0 || samples > frequency * maxRecordingSeconds) return false;
        gapless = {
          frames: count,
          length: Math.round((samples * sampleRate) / frequency) * 2,
          padding: Math.ceil((padding * sampleRate) / frequency) * 2,
        };
      }
    }
    offset += size;
    frames++;
  }
  if (!frames || offset !== bytes.length || (gapless && gapless.frames !== frames - 1))
    return false;
  return gapless ?? { length: pcmLimit, padding: 0 };
}

// Отсекаем тишину и ровный широкополосный шум до запуска распознавателя.
function speechPresent(pcm: Buffer) {
  let active = 0;
  for (let start = 0; start + 640 <= pcm.length; start += 640) {
    let sum = 0,
      crossings = 0,
      previous = 0;
    for (let pos = start; pos < start + 640; pos += 2) {
      const sample = pcm.readInt16LE(pos);
      sum += sample * sample;
      if (sample * previous < 0) crossings++;
      previous = sample;
    }
    if (sum > 320 * 90 ** 2 && crossings < 100 && ++active >= 5) return true;
  }
  return false;
}

export function createLocalRecognizer(
  model: 'base' | 'small',
  execute: SpeechProcess = run,
): LocalRecognizer {
  let busy = false;
  const failed = { kind: 'failed' } as const;
  return {
    async transcribe(audio: RecordingAudio, signal) {
      if (
        busy ||
        signal.aborted ||
        !['base', 'small'].includes(model) ||
        !Number.isFinite(audio.durationSeconds) ||
        audio.durationSeconds <= 0 ||
        audio.durationSeconds > maxRecordingSeconds ||
        !audio.bytes.length ||
        audio.bytes.byteLength > maxRecordingBytes
      )
        return failed;
      const input = Buffer.from(audio.bytes);
      const format =
        audio.type === 'audio/ogg' ? 'ogg' : audio.type === 'audio/mpeg' ? 'mp3' : null;
      if (!format) return failed;
      const info =
        format === 'ogg'
          ? oggComplete(input) && { length: pcmLimit, padding: 0 }
          : mp3Complete(input);
      if (!info) return failed;
      busy = true;
      try {
        const decoding = AbortSignal.any([signal, AbortSignal.timeout(5000)]);
        const maximum = info.length + info.padding;
        const decoded = await execute(format, input, maximum, decoding);
        if (!decoded || decoded.length > maximum || decoded.length % 2) return failed;
        const pcm = decoded.subarray(0, info.length);
        if (
          decoding.aborted ||
          pcm.length > pcmLimit ||
          Math.abs(pcm.length / (sampleRate * 2) - audio.durationSeconds) > 1 ||
          !speechPresent(pcm)
        )
          return failed;
        const recognition = AbortSignal.any([signal, AbortSignal.timeout(130000)]);
        const output = await execute(model, pcm, 65536, recognition);
        if (recognition.aborted || !output) return failed;
        const split = output.indexOf(10);
        if (split < 1) return failed;
        const cpuMs = Number(output.toString('ascii', 0, split));
        const text = new TextDecoder('utf-8', { fatal: true })
          .decode(output.subarray(split + 1))
          .trim();
        if (!Number.isSafeInteger(cpuMs) || cpuMs < 0) return failed;
        if (
          !/[\p{L}\p{N}]/u.test(text.replaceAll('[неразборчиво]', '')) ||
          text.length > 16384 ||
          text.includes('\0')
        )
          return { ...failed, cpuMs };
        return { kind: 'transcript', text, cpuMs };
      } catch {
        return failed;
      } finally {
        busy = false;
      }
    },
  };
}

export function installedRecognizer() {
  if (!existsSync(worker)) return;
  // Только проверенная при сборке пара исполняемого файла и весов.
  if (existsSync('/opt/speech/ggml-base.bin')) return createLocalRecognizer('base');
}
