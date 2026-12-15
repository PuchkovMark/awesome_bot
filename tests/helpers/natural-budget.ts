import { createHash } from 'node:crypto';
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { byteRequestInput } from '../../src/core/context/budget';
import type { InputCounter } from '../../src/core/context/request-budget';
import { deepSeekModel } from '../../src/llm/deepseek-input';
import type { LlmClient } from '../../src/llm/types';
import { prepareRequest } from '../../src/llm/validation';
import { contextTokens } from '../fixtures/external-acceptance';
import { naturalPairs } from '../fixtures/natural-pairs';
import { privatePath } from './acceptance-budget';

// Разрешение на 196 не авторизует ни одной реплики 195.
export function naturalMeter() {
  const h = createHash('sha256');
  for (const path of [
    'tests/application-natural-requests-model.test.ts',
    'tests/fixtures/natural-pairs.ts',
    'tests/helpers/natural-budget.ts',
    'tests/helpers/natural-experiment.ts',
    'tests/helpers/acceptance-budget.ts',
    'tests/helpers/acceptance-comparison.ts',
    'tests/fixtures/external-acceptance.ts',
  ])
    h.update(path).update('\0').update(readFileSync(path)).update('\0');
  return h.digest('hex');
}

function positive(n: number) {
  return n > 0 && Number.isSafeInteger(n);
}

export function naturalBudget(env: NodeJS.ProcessEnv, revision: string) {
  const meter = naturalMeter();
  if (
    env.RUN_NATURAL_REQUESTS_MODEL !== '1' ||
    env.NATURAL_CONTRACT_OUT !== undefined ||
    env.NATURAL_APPROVED_REVISION !== revision ||
    !/^[0-9a-f]{40}$/.test(revision) ||
    env.NATURAL_APPROVED_METER !== meter ||
    env.LLM_MODEL !== deepSeekModel
  )
    throw Error('Нужно отдельное разрешение на серию 195');
  const limits = {
    input: Number(env.NATURAL_MAX_INPUT_TOKENS),
    output: Number(env.NATURAL_MAX_OUTPUT_TOKENS),
    inputPrice: Number(env.NATURAL_INPUT_NANO_USD),
    outputPrice: Number(env.NATURAL_OUTPUT_NANO_USD),
    money: Number(env.NATURAL_MAX_NANO_USD),
  };
  if (
    !Object.values(limits).every(positive) ||
    !positive(limits.input * limits.inputPrice + limits.output * limits.outputPrice)
  )
    throw Error('Не заданы безопасные пределы');
  const path = privatePath(env.NATURAL_REPORT);
  writeFileSync(path, JSON.stringify({ revision, meter, model: deepSeekModel, limits }) + '\n', {
    flag: 'wx',
    mode: 0o600,
  });
  const record = (row: unknown) => appendFileSync(path, JSON.stringify(row) + '\n');
  let input = 0,
    output = 0,
    stopped = false;
  const sent = new Set<string>();
  function check() {
    if (stopped) throw Error('Серия 195 остановлена');
  }
  function guard(client: LlmClient, count: InputCounter, id: string): LlmClient {
    return {
      async complete(request) {
        try {
          check();
          if (!naturalPairs.some((row) => row.id === id) || request.signal?.aborted)
            throw Error('Вне разрешённого набора');
          const limit = Math.min(2048, request.maxOutputTokens);
          const limited = { ...request, maxOutputTokens: limit };
          const { text, media } = count(limited);
          if (!positive(limit) || !positive(text) || media || text + 256 + limit > contextTokens)
            throw Error('Запрос выходит за границы');
          const body = prepareRequest(limited, deepSeekModel, true).body;
          const digest = createHash('sha256').update(id).update(body).digest('hex');
          if (sent.has(digest)) throw Error('Повтор запрещён');
          const reserve = Math.max(
            byteRequestInput(limited),
            Buffer.byteLength(body) + 256,
            text + 256,
          );
          input += reserve;
          output += limit;
          if (
            !positive(input) ||
            !positive(output) ||
            input > limits.input ||
            output > limits.output ||
            input * limits.inputPrice + output * limits.outputPrice > limits.money
          )
            throw Error('Недостаточный остаток');
          // Полный резерв остаётся списанным и при обрыве, и при успешном ответе.
          record({ id, digest, reserve, limit, input, output });
          sent.add(digest);
          const result = await client.complete(limited);
          if (result.kind === 'error') throw Error('Ошибка модели');
          const { input: used, output: generated } = result.usage;
          if (
            used === null ||
            !positive(used) ||
            used > reserve ||
            generated === null ||
            !Number.isSafeInteger(generated) ||
            generated < 0 ||
            generated > limit
          )
            throw Error('Квитанция вне резерва');
          record({ digest, used, generated });
          return result;
        } catch (error) {
          stopped = true;
          throw error;
        }
      },
    };
  }
  return { check, guard, record };
}
