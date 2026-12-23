import { createHash } from 'node:crypto';
import type { CreatedFormat, DocumentPublication } from '../contracts/message-document';
import { createdFormats } from '../contracts/message-document';
import type { LlmRequest, LlmToolCall } from '../llm/types';
import type { AgentLoopSummary } from '../core/agent-loop/types';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { conversionTimeoutMs, type OfficeCreator } from '../documents/converter';
import { buildCreatedFile, createOfficeFile } from '../documents/creation';
import { documentRequestStore } from '../storage/document-request-store';
import type { Storage } from '../storage/types';
import type { RuntimeTool } from '../tools/registry';

interface SavedStep {
  readonly digest: string;
  readonly calls: readonly LlmToolCall[];
}
const stepsKey = 'create-file-model-decisions';
export function fileCreationSession(
  storage: Storage,
  work: QueueHandlerInput,
  sources: () => readonly number[],
  current: () => boolean,
  create: OfficeCreator,
  permitted?: (format: unknown, content: unknown) => boolean,
) {
  const progress = documentRequestStore(storage, work.scope, work.jobId);
  const saved = progress.note(stepsKey);
  const replay: readonly SavedStep[] | undefined = saved ? JSON.parse(saved) : undefined;
  const previous = replay && progress.read()?.attempts_json;
  const steps: SavedStep[] = [];
  let next = 0;
  let publication: DocumentPublication | undefined;
  let quotaNotice: string | undefined;
  function digest(request: LlmRequest) {
    // Время подачи запроса меняется после перезапуска. Все фактически показанные модели данные сверяются заново.
    const system = request.system.replace(
      /(Окружение харнеса:\n\{)"utc":"[^"]+","local":"[^"]+",/u,
      '$1',
    );
    return createHash('sha256')
      .update(JSON.stringify([system, request.messages, request.tools, sources()]))
      .digest('hex');
  }
  const tool: RuntimeTool = {
    name: 'create_file',
    description:
      'Упакуй уже готовое содержание в один файл по явной просьбе. Вызови отдельно. Для TXT передай в content сам текст с переносами строк без JSON-обёртки. Для остальных форматов передай строку JSON. Для json сохрани исходные данные, для csv и xlsx нужен объект {"headers":["Имя"],"rows":[["чай"]]}, для docx и pdf объект {"blocks":[{"kind":"heading","text":"Название"},{"kind":"paragraph","text":"Текст"}]}. Сохрани типы и значения.',
    access: 'write',
    requiredCapabilities: ['uploadDocument'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['format', 'content'],
      properties: {
        format: { type: 'string', enum: createdFormats },
        content: { type: 'string', minLength: 1 },
      },
    },
    async execute(args, context) {
      const format = args.format as CreatedFormat;
      const terminal = (text: string, outcome: 'success' | 'denied' | 'failed') => ({
        text,
        outcome,
        fileAnswer: true as const,
      });
      const requester = await storage.contextMessages.get(work.scope, work.messageId);
      if (
        !current() ||
        (permitted && !permitted(format, args.content)) ||
        !steps.length ||
        !work.documentQuota ||
        !work.route ||
        work.route.kind === 'initiative' ||
        work.voiceTranscript !== undefined ||
        work.voiceAnswer ||
        !requester ||
        requester.role !== 'user' ||
        requester.senderBot !== false ||
        requester.userId !== context.userId ||
        context.chatId !== work.scope.chatId
      )
        return { text: 'Операция недоступна.', outcome: 'denied' };
      const last = steps.at(-1)!;
      const note = replay ? undefined : { key: stepsKey, value: JSON.stringify(steps) };
      if (!progress.begin(work.messageId, 'create-file:' + last.digest, note))
        return { text: 'Источник изменился.', outcome: 'denied' };
      const stored = progress.read()?.result_text;
      if (stored) {
        publication = progress.publication();
        return terminal(stored, 'success');
      }
      const quota = work.documentQuota;
      const reserve = quota.reserve();
      if (reserve.kind === 'limit') {
        progress.clear();
        const timezone = (await storage.chats.get(work.scope))?.timezone ?? 'UTC';
        const retry = new Intl.DateTimeFormat('ru-RU', {
          dateStyle: 'short',
          timeStyle: 'medium',
          timeZone: timezone,
        }).format(Math.ceil(reserve.retryAt / 1000) * 1000);
        quotaNotice = `Лимит обработки документов исчерпан. Следующая попытка доступна ${retry} (${timezone}).`;
        return terminal(quotaNotice, 'denied');
      }
      if (reserve.kind !== 'ready') {
        progress.clear();
        return terminal('Обработка файла сейчас недоступна.', 'failed');
      }
      try {
        if (!current()) return { text: 'Источник недоступен.', outcome: 'denied' };
        const input = progress.source({
          name: 'content.json',
          bytes: Buffer.from(String(args.content)),
        });
        const content = Buffer.from(input.bytes).toString('utf8');
        if (permitted && !permitted(format, content)) {
          progress.clear();
          return { text: 'Выбранный текст изменился.', outcome: 'denied' };
        }
        let startedAt: number | undefined;
        const start = () => {
          if (!current() || !progress.remainingLocalTime(conversionTimeoutMs)) return false;
          const allowed = quota.start();
          if (allowed !== true) return allowed;
          if (!progress.startLocalTime(conversionTimeoutMs)) return false;
          startedAt = performance.now();
          return true;
        };
        let result;
        try {
          result =
            format === 'json' || format === 'csv' || format === 'txt'
              ? start() === true
                ? buildCreatedFile(format, content)
                : { kind: 'cancelled' as const }
              : await createOfficeFile(format, content, create, {
                  signal: work.signal,
                  timeMs: progress.remainingLocalTime(conversionTimeoutMs),
                  start,
                });
        } finally {
          if (startedAt !== undefined && current())
            progress.finishLocalTime(Math.ceil(performance.now() - startedAt));
        }
        if (!current()) return { text: 'Источник недоступен.', outcome: 'denied' };
        if (result.kind !== 'ready') {
          progress.clear();
          return terminal(
            result.kind === 'file_limit'
              ? 'Готовый файл превышает 8 МиБ.'
              : 'Не удалось подготовить файл ' + format.toUpperCase() + '.',
            'failed',
          );
        }
        const caption = 'Готов файл ' + format.toUpperCase() + '.';
        progress.result(caption, [result.file]);
        publication = progress.publication();
        return terminal(caption, 'success');
      } finally {
        quota.release();
      }
    },
  };
  return {
    tool,
    bound: () => !!replay || !!publication,
    quotaNotice: () => quotaNotice,
    observe(request: LlmRequest, calls: readonly LlmToolCall[]) {
      steps.push({ digest: digest(request), calls });
    },
    ...(replay && {
      previous: previous ? (JSON.parse(previous) as AgentLoopSummary) : undefined,
      restore(request: LlmRequest) {
        const step = replay[next++];
        return step?.digest === digest(request) ? step.calls : ('stale' as const);
      },
    }),
    publication(summary: AgentLoopSummary) {
      if (publication) progress.usage(summary);
      return publication;
    },
  };
}
