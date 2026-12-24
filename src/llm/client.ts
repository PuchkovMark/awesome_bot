import { createRequire } from 'node:module';
import type { Agent } from 'undici';
import { llmFailure } from './errors';
import { llmUserAgent, normalizeResponse, opencodeGoEndpoint } from './opencode';
import { nonblank, positiveInteger, prepareRequest } from './validation';
import type { PreparedRequest } from './validation';
import type {
  LlmClient,
  LlmClientOptions,
  LlmConfig,
  LlmFailure,
  LlmRequest,
  LlmResult,
} from './types';

// Только для запросов, время генерации которых определяет поставщик.
// Общий диспетчер приложения и срок установления соединения не меняются.
let providerAgent: Agent | undefined;
function waitForProvider(url: string, init: RequestInit) {
  if (!providerAgent) {
    const { Agent } = createRequire(import.meta.url)('undici') as typeof import('undici');
    providerAgent = new Agent({ headersTimeout: 0, bodyTimeout: 0 });
  }
  return globalThis.fetch(url, Object.assign({}, init, { dispatcher: providerAgent }));
}

function retryAt(header: string | null, receivedAt: number): number | undefined {
  if (!header) return undefined;
  if (/^\d+$/u.test(header)) {
    const deadline = receivedAt + Number(header) * 1_000;
    return Number.isSafeInteger(deadline) && deadline <= 8_640_000_000_000_000
      ? deadline
      : undefined;
  }
  const fixed = /^[A-Z][a-z]{2}, \d{2} [A-Z][a-z]{2} \d{4} \d{2}:\d{2}:\d{2} GMT$/u;
  const long = /^([A-Z][a-z]+), (\d{2})-([A-Z][a-z]{2})-(\d{2}) (\d{2}:\d{2}:\d{2}) GMT$/u.exec(
    header,
  );
  const short = /^([A-Z][a-z]{2}) ([A-Z][a-z]{2}) ( \d|\d{2}) (\d{2}:\d{2}:\d{2}) (\d{4})$/u.exec(
    header,
  );
  let canonical: string;
  if (long) {
    const [, dayOfWeek, day, month, suffix, time] = long;
    const now = new Date(receivedAt).getUTCFullYear();
    const candidate = now + ((Number(suffix) - (now % 100) + 100) % 100);
    const weekday = dayOfWeek!.slice(0, 3);
    const date = (year: number) => `${weekday}, ${day} ${month} ${year} ${time} GMT`;
    const horizon = new Date(receivedAt);
    horizon.setUTCFullYear(now + 50);
    canonical = date(Date.parse(date(candidate)) > horizon.getTime() ? candidate - 100 : candidate);
    const parsed = new Date(canonical);
    if (parsed.toLocaleDateString('en-US', { weekday: 'long', timeZone: 'UTC' }) !== dayOfWeek)
      return undefined;
  } else if (short) {
    const [, weekday, month, day, time, year] = short;
    canonical = `${weekday}, ${day!.trim().padStart(2, '0')} ${month} ${year} ${time} GMT`;
  } else if (fixed.test(header)) canonical = header;
  else return undefined;

  const deadline = Date.parse(canonical);
  return Number.isSafeInteger(deadline) && new Date(deadline).toUTCString() === canonical
    ? Math.max(receivedAt, deadline)
    : undefined;
}

async function contextFailure(response: Response) {
  if (
    ![400, 413, 422].includes(response.status) ||
    !response.headers.get('content-type')?.toLowerCase().includes('json') ||
    !response.body
  )
    return false;
  const reader = response.body.getReader();
  const timeout = setTimeout(() => {
    void reader.cancel().catch(() => {});
  }, 350);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      size += next.value.byteLength;
      if (size > 4096) return false;
      chunks.push(next.value);
    }
    const detail = JSON.parse(Buffer.concat(chunks).toString('utf8'))?.error;
    return (
      ['context_length_exceeded', 'context_window_exceeded', 'context_length_error'].includes(
        detail?.code,
      ) ||
      (typeof detail?.message === 'string' &&
        /(?:maximum context length|input exceeds (?:the )?context (?:window|length)|prompt is too long for (?:this|the) model)/iu.test(
          detail.message,
        ))
    );
  } catch {
    return false;
  } finally {
    clearTimeout(timeout);
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

function httpFailure(status: number, retryHeader: string | null): LlmFailure {
  if (status === 401) return llmFailure('authentication');
  if (status === 403) return llmFailure('forbidden');
  if (status === 429) {
    const failure = llmFailure('rate_limit');
    const deadline = retryAt(retryHeader, Date.now());
    return deadline === undefined ? failure : Object.freeze({ ...failure, retryAt: deadline });
  }
  if (status >= 500 && status <= 599) return llmFailure('server');
  return llmFailure('http');
}
/** Создание явно и синхронно; конфигурация не читается из окружения. */
export function createLlmClient(config: LlmConfig, options: LlmClientOptions = {}): LlmClient {
  const prepare = prepareLlmCall(config, options);
  return Object.freeze({
    async complete(request: LlmRequest): Promise<LlmResult> {
      const send = prepare(request);
      return send ? send() : llmFailure('invalid_request');
    },
  });
}

/** Между подсчётом и отправкой Mastra выполняет асинхронные проверки.
 * Изменения переданного объекта уже не меняют адресата, схемы или размер входа. */
export function prepareLlmCall(config: LlmConfig, options: LlmClientOptions) {
  let model: string, apiKey: string, timeoutMs: number | 'provider', maxResponseBytes: number;
  let transport: NonNullable<LlmClientOptions['fetch']>;
  try {
    if (
      !config ||
      config.provider !== 'opencode' ||
      !nonblank(config.model) ||
      config.model === 'hy4-flash' ||
      config.model === 'claude-haiku-5-5' ||
      /[\r\n\0]/.test(config.model) ||
      typeof config.apiKey !== 'string' ||
      !/^[!-~]+$/.test(config.apiKey)
    )
      throw Error();
    model = config.model;
    if (
      options.effort !== undefined &&
      (model !== 'deepseek-v4.1-flash' ||
        options.mainConversation !== undefined ||
        (options.effort !== 'max' && options.effort !== 'low'))
    )
      throw Error();
    apiKey = config.apiKey;
    timeoutMs = options.timeoutMs ?? 60_000;
    maxResponseBytes =
      options.maxResponseBytes ??
      ((options.effort || options.mainConversation) && model === 'deepseek-v4.1-flash'
        ? 8 * 1_048_576
        : 1_048_576);
    // Node.js превращает больший timeout в 1 мс; не допускать неявной подмены.
    if (
      (timeoutMs !== 'provider' && (!positiveInteger(timeoutMs) || timeoutMs > 2_147_483_647)) ||
      !positiveInteger(maxResponseBytes)
    )
      throw Error();
    if (options.fetch !== undefined && typeof options.fetch !== 'function') throw Error();
    transport =
      options.fetch ??
      (timeoutMs === 'provider' ? waitForProvider : (url, init) => globalThis.fetch(url, init));
  } catch {
    throw new TypeError('Некорректная конфигурация клиента LLM.');
  }
  const effort =
    options.effort ??
    (options.mainConversation === true && model === 'deepseek-v4.1-flash' ? 'max' : false);
  return function prepare(request: LlmRequest) {
    let prepared: PreparedRequest;
    try {
      prepared = prepareRequest(request, model, effort);
    } catch {
      return;
    }
    return async function send(): Promise<LlmResult> {
      if (prepared.signal?.aborted) return llmFailure('cancelled');
      const controller = new AbortController();
      let stopped: LlmFailure | undefined;
      let finishStop: (value: LlmFailure) => void = () => {};
      const halted = new Promise<LlmFailure>((resolve) => {
        finishStop = resolve;
      });
      let reader: ReadableStreamDefaultReader<Uint8Array> | undefined;
      const stop = (failure: LlmFailure) => {
        if (stopped) return;
        stopped = failure;
        finishStop(failure);
        // Не передавать наружу reason от вызывающего компонента.
        controller.abort();
      };
      const onAbort = () => stop(llmFailure('cancelled'));
      prepared.signal?.addEventListener('abort', onAbort, { once: true });
      const timer =
        timeoutMs === 'provider'
          ? undefined
          : setTimeout(() => stop(llmFailure('timeout')), timeoutMs);
      try {
        if (prepared.signal?.aborted) onAbort();
        if (stopped) return stopped;
        const operation = (async (): Promise<LlmResult> => {
          try {
            const response = await transport(opencodeGoEndpoint, {
              method: 'POST',
              redirect: 'error',
              signal: controller.signal,
              headers: {
                Authorization: `Bearer ${apiKey}`,
                'Content-Type': 'application/json',
                'User-Agent': llmUserAgent,
                'x-opencode-session': prepared.sessionId,
              },
              body: prepared.body,
            });
            if (stopped || response.redirected || response.status !== 200) {
              const failure =
                stopped ??
                (!response.redirected && (await contextFailure(response))
                  ? llmFailure('context_length')
                  : httpFailure(
                      response.status,
                      response.status === 429 ? response.headers.get('Retry-After') : null,
                    ));
              // При позднем ответе или HTTP-отказе тело не накапливается.
              try {
                if (response.body) response.body.cancel().catch(() => {});
              } catch {
                /* Без raw-ошибки. */
              }
              return failure;
            }
            if (!response.body) return llmFailure('invalid_response');
            reader = response.body.getReader();
            const chunks: Uint8Array[] = [];
            let size = 0;
            for (;;) {
              const next = await reader.read();
              if (stopped) return stopped;
              if (next.done) break;
              size += next.value.byteLength;
              if (size > maxResponseBytes) return llmFailure('response_too_large');
              chunks.push(next.value);
            }
            const bytes = new Uint8Array(size);
            let offset = 0;
            for (const chunk of chunks) {
              bytes.set(chunk, offset);
              offset += chunk.byteLength;
            }
            try {
              const value: unknown = JSON.parse(
                new TextDecoder('utf-8', { fatal: true }).decode(bytes),
              );
              return normalizeResponse(value, effort === 'max');
            } catch {
              return llmFailure('invalid_response');
            }
          } catch {
            return stopped ?? llmFailure('network');
          }
        })();
        return await Promise.race([operation, halted]);
      } finally {
        clearTimeout(timer);
        prepared.signal?.removeEventListener('abort', onAbort);
        try {
          if (reader) reader.cancel().catch(() => {});
        } catch {
          /* Отмена не задерживает завершение. */
        }
        try {
          reader?.releaseLock();
        } catch {
          /* Незавершённое чтение может удерживать lock до отмены. */
        }
      }
    };
  };
}
