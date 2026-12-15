import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, expect, test } from 'vitest';
import { corpus } from './fixtures/voice/benchmark';

const dirs: string[] = [];
function temporary() {
  const dir = mkdtempSync(join(tmpdir(), 'voice-consent-'));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});
const shell = 'ops/stack/tests/voice-consented.sh';
test('196. Нет отдельного разрешения — даже расположение набора не раскрывается', () => {
  const result = spawnSync('bash', [shell, 'missing', 'private-cases'], {
    env: { PATH: process.env.PATH },
    encoding: 'utf8',
  });
  expect(result.status).toBe(2);
  expect(result.stderr).toContain('согласие');
  expect(result.stderr).not.toContain('private-cases');
  expect(result.stdout).toBe('');
});

const phrase = 'Вера не придёт в среду в три';
const item = {
  id: 'clip-001',
  consent: true,
  text: phrase,
  names: ['Вера'],
  dates: ['среду'],
  numbers: ['три'],
  negation: ['не'],
};
// Одна секунда цифровой тишины. Ни захвата микрофона, ни загрузки весов.
function sample() {
  const wav = Buffer.alloc(32044);
  wav.write('RIFF');
  wav.writeUInt32LE(32036, 4);
  wav.write('WAVEfmt ', 8);
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(1, 22);
  wav.writeUInt32LE(16000, 24);
  wav.writeUInt32LE(32000, 28);
  wav.writeUInt16LE(2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write('data', 36);
  wav.writeUInt32LE(32000, 40);
  return wav;
}
function check(mode: string) {
  const dir = temporary(),
    source = join(dir, 'cases');
  mkdirSync(source, { mode: 0o700 });
  const wav = sample();
  const sha256 = createHash('sha256').update(wav).digest('hex');
  const entry = {
    ...item,
    sha256: mode === 'changed' ? '0'.repeat(64) : sha256,
    consent: mode !== 'missing',
  };
  const approval = {
    purpose: '196',
    consent: true,
    until: mode === 'expired' ? '2000-01-01T00:00:00Z' : '2099-01-01T00:00:00Z',
    cases: [entry],
  };
  writeFileSync(join(source, 'approval.json'), JSON.stringify(approval), { mode: 0o600 });
  writeFileSync(join(source, 'clip-001.wav'), wav, { mode: 0o600 });
  if (mode === 'open') chmodSync(join(source, 'clip-001.wav'), 0o644);
  const script = [
    'import runpy,sys',
    'from pathlib import Path',
    'load = runpy.run_path(sys.argv[1])',
    'check = load["prepare"](Path("cases").resolve())',
    'if sys.argv[2]=="revoked": Path("cases/approval.json").unlink()',
    'if sys.argv[2]=="withdrawn": Path("cases/clip-001.wav").unlink()',
    'check()',
  ].join('\n');
  return spawnSync(
    'python3',
    ['-I', '-B', '-c', script, resolve('ops/stack/tests/voice-consented.py'), mode],
    {
      cwd: dir,
      encoding: 'utf8',
    },
  );
}
test('196. Срок, согласие на каждый файл, закрытый доступ и отзыв проверяются до публикации', () => {
  expect(check('ok').status).toBe(0);
  for (const mode of ['changed', 'expired', 'missing', 'open', 'revoked', 'withdrawn']) {
    const result = check(mode);
    expect(result.status, mode).not.toBe(0);
    expect(result.stdout).toBe('');
    expect(result.stderr).not.toContain(phrase);
  }
});
function summary(live: boolean) {
  const dir = temporary();
  writeFileSync(join(dir, 'corpus.json'), JSON.stringify([{ ...item, seconds: 1 }]));
  const clips = live ? [item] : corpus;
  const lines = [];
  for (const engine of ['direct', 'mcp'])
    for (const model of ['base', 'small']) {
      const runs = [clips[0]!, ...clips, { id: 'silence', text: '' }, { id: 'noise', text: '' }];
      for (const [i, r] of runs.entries())
        lines.push(
          JSON.stringify({
            engine,
            model,
            first: i === 0,
            clip: r.id,
            text: live ? r.text.replace('среду', 'пятницу') : r.text,
            ms: 200,
            cpu: 100,
            rss: 400,
          }),
        );
    }
  const result = spawnSync(
    process.execPath,
    [resolve('ops/stack/tests/voice-summary.mjs'), ...(live ? ['--consented'] : [])],
    {
      cwd: dir,
      input: lines.join('\n'),
      encoding: 'utf8',
    },
  );
  expect(result.status).toBe(0);
  expect(result.stdout).not.toMatch(/Вера|среду|пятницу|clip-|wav|text|аудио/iu);
  return result.stdout
    .trim()
    .split('\n')
    .map((line) => JSON.parse(line));
}
test('196. Обе модели в обоих режимах показывают только агрегаты, замечают подмену даты и отдельно учитывают шум', () => {
  const records = summary(true);
  expect(records).toHaveLength(4);
  for (const row of records)
    expect(row).toMatchObject({
      count: 1,
      dateReviews: 1,
      errors: 1,
      words: 7,
      median: 0.2,
      p95: 0.2,
      controls: [0, 0],
      markers: { names: [1, 1], dates: [0, 1], negation: [1, 1], numbers: [1, 1] },
    });
  for (const row of summary(false)) expect(row).toMatchObject({ errors: 0, wer: 0 });
});
