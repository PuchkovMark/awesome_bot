import { createHash } from 'node:crypto';
import { lstatSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, relative, resolve } from 'node:path';
import Database from 'better-sqlite3';
import { byteRequestInput } from '../../src/core/context/budget';
import type { InputCounter } from '../../src/core/context/request-budget';
import { deepSeekModel } from '../../src/llm/deepseek-input';
import type { LlmClient, LlmRequest } from '../../src/llm/types';
import { prepareRequest } from '../../src/llm/validation';
import { cohort, cohortHash, contextTokens, type Series } from '../fixtures/external-acceptance';

export const meterFiles = [
  'tests/application-intent-selection-model.test.ts',
  'tests/fixtures/intent-selection.ts',
  'tests/fixtures/external-acceptance.ts',
  'tests/helpers/acceptance-budget.ts',
  'tests/helpers/acceptance-comparison.ts',
  'tests/helpers/acceptance-score.ts',
];
export function meterHash() {
  const hash = createHash('sha256');
  for (const path of meterFiles)
    hash.update(path).update('\0').update(readFileSync(path)).update('\0');
  return hash.digest('hex');
}

// Денежные суммы — целые миллиардные доли USD, ставки — согласованные
// верхние границы за один токен без скидок и зачёта кэша.
export type Permission = {
  approved: boolean;
  series: Series;
  model: string;
  meter: string;
  input: number;
  output: number;
  money: number;
  inputPrice: number;
  outputPrice: number;
};
export function permission(env: NodeJS.ProcessEnv): Permission {
  return {
    approved: env.INTENT_APPROVED === '1',
    series: env.INTENT_SERIES as Series,
    model: env.LLM_MODEL ?? '',
    meter: meterHash(),
    input: Number(env.INTENT_MAX_INPUT_TOKENS),
    output: Number(env.INTENT_MAX_OUTPUT_TOKENS),
    money: env.INTENT_SERIES === 'pilot' ? 0 : Number(env.INTENT_MAX_NANO_USD),
    inputPrice: env.INTENT_SERIES === 'pilot' ? 0 : Number(env.INTENT_INPUT_NANO_USD),
    outputPrice: env.INTENT_SERIES === 'pilot' ? 0 : Number(env.INTENT_OUTPUT_NANO_USD),
  };
}
function positive(n: number) {
  return Number.isSafeInteger(n) && n > 0;
}
function signature(p: Permission) {
  if (
    !p.approved ||
    p.model !== deepSeekModel ||
    !['full', 'pilot'].includes(p.series) ||
    !/^[0-9a-f]{64}$/u.test(p.meter)
  )
    throw Error('Нет разрешения на эту модель и серию');
  if (![p.input, p.output].every(positive)) throw Error('Не заданы безопасные пределы');
  if (p.series === 'full') {
    if (!positive(p.inputPrice) || !positive(p.outputPrice)) throw Error('Неизвестна верхняя цена');
    if (!positive(p.money) || !positive(p.input * p.inputPrice + p.output * p.outputPrice))
      throw Error('Не заданы безопасные пределы');
  } else if (p.input > 52000 || p.output > 8192)
    throw Error('Проба ограничена 52 000 входных и 8 192 выходных токенов');
  return JSON.stringify({ cohortHash, ...p });
}

export function privatePath(path: string | undefined) {
  if (
    !path ||
    !isAbsolute(path) ||
    resolve(path) !== path ||
    realpathSync(dirname(path)) !== dirname(path) ||
    !relative(process.cwd(), path).startsWith('../') ||
    lstatSync(dirname(path)).mode & 0o077
  )
    throw Error('Нужен закрытый каталог вне репозитория');
  return path;
}

// Создавать ровно один раз до старта. Потеря файла никогда не пополняет лимит.
export function initialize(path: string, p: Permission) {
  const approval = signature(p);
  writeFileSync(privatePath(path), '', { flag: 'wx', mode: 0o600 });
  const db = new Database(path, { fileMustExist: true });
  try {
    db.exec(
      'CREATE TABLE approval(value TEXT NOT NULL); CREATE TABLE runs(revision TEXT PRIMARY KEY); CREATE TABLE calls (' +
        'digest TEXT PRIMARY KEY, label TEXT NOT NULL, tier TEXT NOT NULL, started INTEGER DEFAULT (unixepoch()),' +
        'input INTEGER NOT NULL, output INTEGER NOT NULL, usedInput INTEGER, usedOutput INTEGER, failed INTEGER DEFAULT 0);',
    );
    db.prepare('INSERT INTO approval VALUES (?)').run(approval);
  } finally {
    db.close();
  }
}

type Balance = {
  calls: number;
  input: number;
  output: number;
  usedInput: number;
  usedOutput: number;
  unconfirmed: number;
};
export function budget(path: string, p: Permission, rev: string) {
  const approved = signature(p);
  const allowed = new Set(cohort(rev, p.series).map((x) => x.id));
  const stat = lstatSync(privatePath(path));
  if (!stat.isFile() || stat.nlink !== 1 || stat.mode & 0o077)
    throw Error('Файл лимитов небезопасен');
  const db = new Database(path, { fileMustExist: true });
  let stopped = false;
  function balance() {
    const state = db
      .prepare(
        'SELECT count(*) calls, ' +
          'coalesce(sum(coalesce(usedInput,input)),0) input, coalesce(sum(coalesce(usedOutput,output)),0) output,' +
          'coalesce(sum(usedInput),0) usedInput, coalesce(sum(usedOutput),0) usedOutput, ' +
          'count(*) FILTER (WHERE usedInput IS NULL OR failed=1) unconfirmed FROM calls',
      )
      .get() as Balance;
    return {
      ...state,
      upperNanoUSD:
        p.series === 'pilot' ? null : state.input * p.inputPrice + state.output * p.outputPrice,
    };
  }
  function check() {
    if (db.prepare('SELECT value FROM approval').pluck().get() !== approved)
      throw Error('Неверный бюджет');
    if (stopped || balance().unconfirmed) throw Error('Серия остановлена. Проверьте остаток');
  }
  try {
    check();
  } catch (error) {
    db.close();
    throw error;
  }
  const reserve = db.transaction(
    (digest: string, label: string, tier: string, input: number, output: number) => {
      check();
      const state = balance();
      if (
        state.input + input > p.input ||
        state.output + output > p.output ||
        (state.upperNanoUSD !== null &&
          state.upperNanoUSD + input * p.inputPrice + output * p.outputPrice > p.money)
      )
        throw Error('Недостаточный остаток');
      const inserted = db
        .prepare('INSERT OR IGNORE INTO calls (digest,label,tier,input,output) VALUES (?,?,?,?,?)')
        .run(digest, label, tier, input, output);
      if (inserted.changes !== 1) throw Error('Повтор запроса запрещён');
    },
  );
  function guard(
    client: LlmClient,
    counter: InputCounter,
    label: string,
    tier: 'main' | 'auxiliary',
  ): LlmClient {
    return {
      async complete(request: LlmRequest) {
        try {
          if (!allowed.has(label) || request.signal?.aborted) throw Error('Запрос вне серии');
          const output = Math.min(request.maxOutputTokens, p.series === 'pilot' ? 2048 : 4096);
          const limited = { ...request, maxOutputTokens: output };
          const body = prepareRequest(limited, p.model, true).body;
          const digest = createHash('sha256').update(rev).update(label).update(body).digest('hex');
          const { text, media } = counter(limited);
          if (
            !positive(text) ||
            media ||
            !positive(output) ||
            output > 4096 ||
            text + 256 + output > contextTokens
          )
            throw Error('Неподдерживаемый запрос');
          // На крайних цепочках не полагаемся на погрешность токенизатора.
          const input = Math.max(
            text + 256,
            byteRequestInput(request),
            Buffer.byteLength(body) + 256,
          );
          reserve.immediate(digest, label, tier, input, output);
          const result = await client.complete(limited);
          if (result.kind === 'error') throw Error('Ошибка провайдера. Резерв сохранён');
          const { input: used, output: generated } = result.usage;
          if (
            used === null ||
            generated === null ||
            !positive(used) ||
            !Number.isSafeInteger(generated) ||
            generated < 0
          )
            throw Error('Неполная квитанция. Резерв сохранён');
          const failed = used > input || generated > output;
          const changed = db
            .prepare(
              'UPDATE calls SET usedInput=?,usedOutput=?,failed=? WHERE digest=? AND usedInput IS NULL',
            )
            .run(used, generated, Number(failed), digest);
          if (failed || changed.changes !== 1) throw Error('Квитанция вне резерва');
          return result;
        } catch (error) {
          stopped = true;
          throw error;
        }
      },
    };
  }
  function start() {
    check();
    if (db.prepare('INSERT OR IGNORE INTO runs VALUES (?)').run(rev).changes !== 1)
      throw Error('Повтор серии по этому разрешению запрещён');
  }
  return { start, guard, check, balance, close: () => db.close() };
}
