import { assessDocumentRequest } from './media-decision';
import { createHash } from 'node:crypto';
import type { ChannelAdapter } from '../contracts/index';
import { maxDocumentBytes } from '../contracts/message-document';
import { unquotedParts } from '../core/author-text';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopOutcome, AgentLoopSummary } from '../core/agent-loop/types';
import { createJobModelAttempts } from '../core/chat-queue/delegated-attempts';
import type { QueueCompletion, QueueHandlerInput } from '../core/chat-queue/types';
import { estimateRequestInput } from '../core/context/budget';
import { scheduleLlmCall, type LlmAdmission } from '../core/llm-admission';
import { measureModelCall } from '../core/model-measurement';
import {
  conversionTimeoutMs,
  type ConversionProblem,
  type ConversionRequest,
  type ConversionResult,
  type DocumentBlock,
  type DocumentConverter,
  type DocumentEdit,
  type ExchangeFormat,
} from '../documents/converter';
import {
  documentEditingInstructions,
  editBatches,
  editDecision,
  editFragments,
  editMaterial,
  requestsDocumentEdit,
} from '../documents/editing';
import type { LlmClient, LlmRequest } from '../llm/types';
import type { ContextMessage } from '../storage/context-types';
import { documentRequestStore } from '../storage/document-request-store';
import { documentSources } from '../storage/document-sources';
import type { Storage } from '../storage/types';
import type { DocumentFile, DocumentChoice } from '../contracts/message-document';
import { describeDocumentProblem, documentAccess } from './document-tools';

const convert =
  /(?<!\p{L})(?:преобразуй|конвертируй|сконвертируй|переведи|экспортируй|перегон[иь]|собери|сохрани|сделай|создай|пришли|верни|подготовь|оформи|нужен|нужна)(?!\p{L})/iu;
const word =
  /(?<![\p{L}\d])(?:docx|word|ворд\p{L}*|редактируем\p{L}+\s+(?:документ|файл)\p{L}*)(?![\p{L}\d])/iu;
const pdf = /(?<![\p{L}\d])(?:pdf|пдф)(?![\p{L}\d])/iu;
const justPdf = /(?:только|один)\s+(?:pdf|пдф)(?!\p{L})/iu;
const justWord = /(?:только|один)\s+(?:docx|word|ворд)(?!\p{L})/iu;
const unknownFormat =
  /(?<![\p{L}\d])(?:в\s+(?:excel|xlsx?|doc|png|jpe?g|rtf|odt|pptx|txt)|формат[еа]?\s+(?:excel|xlsx?|doc|png|jpe?g|rtf|odt|pptx|txt))(?![\p{L}\d])/iu;
const explicit = /(?<!\p{L})(?:преобразуй|конвертируй|сконвертируй|экспортируй)(?!\p{L})/iu;
const sourceFormat =
  /(?<!\p{L})из\s+(?:(?:этого\s+)?(?:файла|документа)\s+)?(?:word|docx|ворда|pdf|пдф|txt)(?!\p{L})/giu;

// Только целая просьба из слов локального экспорта допускает работу без решения модели.
function simpleConversion(text: string) {
  const body = text
    .toLowerCase()
    .trim()
    .replace(/^(?:\[club\d+\|[^\]]+\]|пен[её]к)[,!: .-]*/iu, '')
    .replace(/^(?:вопрос\s+|теперь\s+|пожалуйста[, ]+)+/iu, '')
    .replace(/[.!]+$/u, '')
    .trim();
  const words = body.split(/\s+/u);
  return (
    convert.test(words[0] ?? '') &&
    words.length > 1 &&
    words
      .slice(1)
      .every((token) =>
        /^(?:из|в|и|мне|формат[еа]?|этот|этого|этой|приложенн(?:ый|ого)|прикрепл[её]нн(?:ый|ого)|файл[а]?|документ[а]?|текст[а]?|только|word|docx?|ворд[ае]?|pdf|пдф|txt)$/iu.test(
          token,
        ),
      )
  );
}

function conversionIntent(text: string) {
  const edit = requestsDocumentEdit(text);
  if (!convert.test(text) && !edit) return;
  if (unknownFormat.test(text)) return { kind: 'unsupported', edit } as const;
  const target = /\sв\s+(?:формат\s+)?(?=(?:pdf|пдф|word|ворд|docx)(?!\p{L}))/iu.exec(text);
  const names = (target ? text.slice(target.index + target[0].length) : text).replace(
    sourceFormat,
    '',
  );
  const formats = namedFormats(names);
  if (edit && !formats.length) formats.push('docx');
  if (formats.length || explicit.test(text)) return { kind: 'convert', formats, edit } as const;
}

function namedFormats(names: string) {
  const formats: ExchangeFormat[] = [];
  if (word.test(names) && !justPdf.test(names)) formats.push('docx');
  if (pdf.test(names) && !justWord.test(names)) formats.push('pdf');
  return formats;
}

function chosenDocument(text: string, choices: readonly DocumentChoice[]) {
  const number = /^\s*#?(\d+)\s*[.!]?\s*$/u.exec(text)?.[1];
  if (number) return choices[Number(number) - 1];
  const normalized = text.normalize('NFC').toLocaleLowerCase('ru');
  const matching = choices.filter(({ name }) =>
    normalized.includes(name.normalize('NFC').toLocaleLowerCase('ru')),
  );
  return matching.length === 1 ? matching[0] : undefined;
}

function problemText(problem: ConversionProblem, format?: ExchangeFormat) {
  switch (problem) {
    case 'file_limit':
      return format
        ? `Результат ${format === 'pdf' ? 'PDF' : 'Word'} превышает 8 МиБ.`
        : describeDocumentProblem(problem);
    case 'package_limit':
      return 'Документ превышает предел ресурсов обработки. Пришли меньший файл.';
    case 'timeout':
      return 'Документ не успел обработаться. Попробуй прислать меньший файл.';
    case 'unsupported':
      return 'Могу преобразовать исходник Word или TXT в Word и PDF.';
    case 'ambiguous':
      return 'Уточни, в каком месте документа нужно внести правки.';
    case 'protected':
    case 'invalid':
      return describeDocumentProblem(problem);
    default:
      return format === 'pdf'
        ? 'Не удалось создать PDF.'
        : format === 'docx'
          ? 'Не удалось подготовить Word.'
          : 'Не удалось обработать документ. Попробуй ещё раз.';
  }
}

export function documentConversions(options: {
  readonly storage: Storage;
  readonly adapter: ChannelAdapter;
  readonly converter: DocumentConverter;
  readonly client: LlmClient;
  readonly model: string;
  readonly admission: LlmAdmission;
  readonly maxOutputTokens: number;
  readonly inputLimit: number;
  sessionId(scope: QueueHandlerInput['scope']): string;
  disclosed(work: QueueHandlerInput): boolean;
  mediaHelp(work: QueueHandlerInput): Promise<string>;
}) {
  const select = documentAccess(options.storage, options.adapter);
  const sources = documentSources(options.storage);
  return async (
    work: QueueHandlerInput,
    question: ContextMessage,
  ): Promise<QueueCompletion | null> => {
    const pending = sources.prompt(work.scope, question);
    const original = pending
      ? await options.storage.contextMessages.get(work.scope, pending.data.requestId)
      : question;
    if (!original) return null;
    const requestText = original.text;
    const intent = conversionIntent(unquotedParts(requestText).join(' '));
    if (!intent) return null;
    const source = await select(work, original, () => options.disclosed(work));
    if (!source) return null;
    const beginAt = performance.now();
    const progress = documentRequestStore(options.storage, work.scope, work.jobId);
    const recordedUsage = progress.read()?.attempts_json;
    const usage = createAttemptSummary(
      recordedUsage ? (JSON.parse(recordedUsage) as AgentLoopSummary) : undefined,
    );
    const snapshot = () => usage.snapshot(Math.max(0, Math.round(performance.now() - beginAt)));
    function finish(result: AgentLoopOutcome): QueueCompletion {
      const summary = snapshot();
      work.recordTrace({
        summary,
        model: {
          name: summary.attempts ? options.model : null,
          invoked: summary.attempts ? 'yes' : 'no',
        },
      });
      return { outcome: 'completed', result: { ...result, summary } };
    }
    const answer = (text: string) => finish({ kind: 'complete', text });
    const ids = [...new Set([...source.ids, question.id, ...(pending ? [pending.id] : [])])];
    const visible = () => source.current() && sources.visible(work.scope, ids);
    const current = () => work.isCurrent() && !work.signal.aborted && visible();
    if (!options.disclosed(work)) return answer(describeDocumentProblem('not_disclosed'));
    if (!current()) return { outcome: 'interrupted' };
    const sourceId = source.sourceId;
    if (!sourceId) return answer(describeDocumentProblem('document_unavailable'));
    let reference = pending?.data.reference;
    let formats = pending?.data.formats ?? (intent.kind === 'convert' ? intent.formats : []);
    if (pending) {
      if (sourceId !== pending.data.sourceId)
        return answer(describeDocumentProblem('document_unavailable'));
      if (pending.data.choices) {
        reference = chosenDocument(question.text, pending.data.choices)?.reference;
        if (!reference) return answer('Укажи имя файла или его номер из списка.');
      } else {
        const value = unquotedParts(question.text)
          .join(' ')
          .replace(/\[club\d+\|[^\]]+\]/giu, '')
          .trim();
        if (
          !/^(?:(?:пенек[, ]+)?(?:в|пришли|давай)\s+)?(?:ворд|word|docx|пдф|pdf)(?:\s+и\s+(?:ворд|word|docx|пдф|pdf))?[.!?]?$/iu.test(
            value,
          )
        )
          return null;
        formats = namedFormats(value);
      }
      if (!sources.consumePrompt(work.scope, pending.id, question)) return null;
    }
    const prompt = (
      text: string,
      fields: { reference?: string; choices?: readonly DocumentChoice[] },
    ): QueueCompletion => ({
      ...answer(text),
      toolSourceIds: ids,
      toolResultsCurrent: visible,
      documentPrompt: { requestId: original.id, sourceId, formats, ...fields },
    });
    if (!pending && !progress.read() && !simpleConversion(requestText)) {
      const decision = await assessDocumentRequest(
        options,
        work,
        requestText,
        {
          name: 'преобразовать приложенный Word или TXT и при необходимости отредактировать его текст',
          selectedDocument: true,
        },
        ids,
        current,
        usage,
      );
      if (decision)
        return decision.kind === 'cancelled' ? { outcome: 'interrupted' } : finish(decision);
    }
    let selected = await source.fetch(work.signal, reference);
    if (selected.kind === 'multiple_documents' && current()) {
      const choice = chosenDocument(original.text, selected.choices);
      if (choice) selected = await source.fetch(work.signal, choice.reference);
      else if (selected.choices.length) {
        const names = selected.choices.map(({ name }, i) => `${i + 1}. ${name}`).join('\n');
        return prompt('Какой документ обработать? Ответь именем или номером.\n' + names, {
          choices: selected.choices,
        });
      }
    }
    if (!current() || selected.kind === 'question_unavailable') return { outcome: 'interrupted' };
    if (selected.kind !== 'found') return answer(describeDocumentProblem(selected.kind));
    if (!formats.length)
      return prompt(
        intent.kind === 'unsupported' && !pending
          ? 'Доступные форматы результата — Word и PDF. Какой нужен?'
          : 'В каком формате прислать документ — Word или PDF?',
        { reference: selected.reference },
      );
    const { verify } = selected;

    const fingerprint = createHash('sha256')
      .update(original.text)
      .update('\0')
      .update(formats.join(','))
      .update('\0')
      .update(selected.file.name)
      .update('\0')
      .update(selected.file.bytes)
      .digest('hex');
    if (!progress.begin(sourceId, fingerprint)) {
      progress.clear();
      return answer('Содержимое выбранного файла изменилось. Повтори просьбу для новой редакции.');
    }
    function output(text: string): QueueCompletion {
      return {
        ...answer(text),
        durableDocument: true,
        document: progress.publication(),
        toolSourceIds: ids,
        toolResultsCurrent: visible,
        verifyToolSources: verify,
      };
    }
    const saved = progress.read()?.result_text;
    if (typeof saved === 'string') return output(saved);
    const quota = work.documentQuota;
    const reserve = quota?.reserve();
    if (reserve?.kind === 'limit') {
      progress.clear();
      const chat = await options.storage.chats.get(work.scope);
      const retry = new Intl.DateTimeFormat('ru-RU', {
        dateStyle: 'short',
        timeStyle: 'short',
        timeZone: chat?.timezone ?? 'UTC',
      }).format(reserve.retryAt);
      return answer(
        `Лимит обработки документов исчерпан. Следующая попытка доступна ${retry} (${chat?.timezone ?? 'UTC'}).`,
      );
    }
    if (!quota || reserve?.kind !== 'ready') {
      progress.clear();
      return { outcome: 'interrupted' };
    }
    const localQuota = quota;
    async function runWorker(file: DocumentFile, request: ConversionRequest) {
      let started: number | undefined;
      let timedOut = false;
      const remaining = progress.remainingLocalTime(conversionTimeoutMs);
      if (remaining <= 0) return { kind: 'timeout' } as const;
      try {
        const result = await options.converter(file, request, {
          signal: work.signal,
          timeMs: remaining,
          start() {
            const allowed = current() && localQuota.start();
            if (allowed !== true) return allowed;
            if (!progress.startLocalTime(conversionTimeoutMs)) {
              timedOut = true;
              return false;
            }
            started = performance.now();
            return true;
          },
        });
        return timedOut && current() ? ({ kind: 'timeout' } as const) : result;
      } finally {
        if (started !== undefined && current())
          progress.finishLocalTime(Math.max(0, Math.ceil(performance.now() - started)));
      }
    }

    type ModelProblem =
      | 'context_limit'
      | 'token_budget_exhausted'
      | 'quota_exhausted'
      | 'llm_wait_timeout'
      | 'llm_provider_paused'
      | 'rate_limit'
      | 'cancelled'
      | 'unavailable';
    const help = intent.edit ? await options.mediaHelp(work) : undefined;
    async function edit(
      snapshotFile: Extract<ConversionResult, { kind: 'inspected' }>,
    ): Promise<ConversionResult | { kind: 'clarify'; question: string } | { kind: ModelProblem }> {
      const all = new Map(snapshotFile.blocks.map((block) => [block.id, block]));
      const fragments = editFragments(requestText, snapshotFile.blocks);
      const attempt = createJobModelAttempts(work, current, options.admission, undefined, true);
      function request(batch: readonly DocumentBlock[]): LlmRequest {
        return {
          system: help + '\n' + documentEditingInstructions,
          messages: [{ role: 'user', text: editMaterial(requestText, batch) }],
          maxOutputTokens: options.maxOutputTokens,
          sessionId: options.sessionId(work.scope),
          signal: work.signal,
        };
      }
      const fits = (batch: readonly DocumentBlock[]) =>
        batch.length <= 30 && estimateRequestInput(request(batch)) <= options.inputLimit;
      const edits: DocumentEdit[] = [];
      for (const batch of editBatches(fragments, fits)) {
        if (!current()) return { kind: 'cancelled' };
        if (!fits(batch)) return { kind: 'context_limit' };
        const input = request(batch);
        const key = createHash('sha256')
          .update(options.model)
          .update(input.system)
          .update(input.messages[0]!.text!)
          .digest('hex');
        let text = progress.note(key);
        const cached = text !== undefined;
        if (!cached) {
          let denied: ModelProblem = 'cancelled';
          const scheduled = await scheduleLlmCall(
            options.admission,
            {
              current,
              signal: work.signal,
              jobSignal: work.signal,
              ...(work.deadline === undefined ? {} : { deadline: work.deadline }),
            },
            (send) => {
              const reservation = attempt.reserve(input, ids);
              if (typeof reservation !== 'object') {
                if (
                  reservation === 'context_limit' ||
                  reservation === 'quota_exhausted' ||
                  reservation === 'token_budget_exhausted'
                )
                  denied = reservation;
                return;
              }
              return send(async () => {
                const step = snapshot().attempts;
                usage.beginAttempt(step);
                progress.usage(snapshot());
                const response = await measureModelCall(
                  reservation,
                  () => options.client.complete(input),
                  { executor: 'main', step },
                );
                if ('usage' in response) {
                  reservation.recordUsage(response.usage);
                  usage.recordUsage(response.usage);
                  if (current()) progress.usage(snapshot());
                }
                return response;
              }, reservation.cancelBeforeSend);
            },
          );
          if (scheduled.kind !== 'ready') {
            return {
              kind:
                scheduled.kind === 'llm_wait_timeout' || scheduled.kind === 'llm_provider_paused'
                  ? scheduled.kind
                  : 'cancelled',
            };
          }
          if (!scheduled.value) return { kind: denied };
          const response = await scheduled.value.catch(() => undefined);
          if (!current()) return { kind: 'cancelled' };
          if (response?.kind !== 'complete')
            return {
              kind:
                response?.kind === 'error' && response.code === 'rate_limit'
                  ? 'rate_limit'
                  : 'unavailable',
            };
          text = response.text;
        }
        const decision = editDecision(text ?? '', batch, all);
        if (decision.kind === 'invalid')
          return {
            kind: 'clarify',
            question: 'Укажи исходный текст, его место в документе и нужную замену.',
          };
        if (decision.kind === 'clarify') return decision;
        if (!cached && text !== undefined) progress.remember(key, text);
        edits.push(...decision.edits);
      }
      if (!current()) return { kind: 'cancelled' };
      return runWorker(progress.source(snapshotFile.file, 'intermediate'), { formats, edits });
    }

    let result;
    try {
      result = await runWorker(
        progress.source(selected.file),
        intent.edit ? { inspect: true } : { formats },
      );
      if (result.kind === 'inspected') result = await edit(result);
    } finally {
      try {
        quota.release();
      } catch {
        // При утрате владения очередью резерв удалится вместе с заявкой.
      }
    }
    if (!current() || result.kind === 'cancelled') return { outcome: 'interrupted' };
    if (
      result.kind === 'quota_exhausted' ||
      result.kind === 'context_limit' ||
      result.kind === 'token_budget_exhausted' ||
      result.kind === 'llm_wait_timeout' ||
      result.kind === 'llm_provider_paused' ||
      result.kind === 'rate_limit'
    ) {
      progress.clear();
      return finish({ kind: result.kind });
    }
    if (result.kind === 'clarify') {
      progress.clear();
      return answer(result.question);
    }
    if (result.kind !== 'converted') {
      progress.clear();
      return answer(problemText(result.kind === 'inspected' ? 'invalid' : result.kind));
    }
    const files = result.files.filter(
      (file) => file.bytes.length > 0 && file.bytes.length <= maxDocumentBytes,
    );
    const errors = formats.flatMap((format) => {
      const present = result.files.find((file) => file.name === `document.${format}`);
      const error =
        present && present.bytes.length > maxDocumentBytes
          ? 'file_limit'
          : !present || !files.includes(present)
            ? (result.errors[format] ?? 'unavailable')
            : undefined;
      return error ? [problemText(error, format)] : [];
    });
    if (!files.length) {
      progress.clear();
      return answer(errors.join(' ') || problemText('unavailable'));
    }
    const caption = ['Готов документ.', ...errors].join(' ');
    progress.result(caption, files);
    return output(caption);
  };
}
