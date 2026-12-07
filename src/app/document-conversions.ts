import { createHash } from 'node:crypto';
import type { ChannelAdapter } from '../contracts/index';
import { maxDocumentBytes } from '../contracts/message-document';
import { unquotedParts } from '../core/author-text';
import { createAttemptSummary } from '../core/agent-loop/summary';
import type { AgentLoopOutcome } from '../core/agent-loop/types';
import type { QueueCompletion, QueueHandlerInput } from '../core/chat-queue/types';
import {
  conversionTimeoutMs,
  type ConversionProblem,
  type DocumentConverter,
  type ExchangeFormat,
} from '../documents/converter';
import type { ContextMessage } from '../storage/context-types';
import { documentRequestStore } from '../storage/document-request-store';
import type { Storage } from '../storage/types';
import { describeDocumentProblem, documentAccess } from './document-tools';

const convert =
  /(?<!\p{L})(?:преобразуй|конвертируй|сконвертируй|переведи|экспортируй|перегон[иь]|сохрани|сделай|создай|пришли|верни|подготовь|оформи|нужен|нужна)(?!\p{L})/iu;
const word =
  /(?<![\p{L}\d])(?:docx|word|ворд\p{L}*|редактируем\p{L}+\s+(?:документ|файл)\p{L}*)(?![\p{L}\d])/iu;
const pdf = /(?<![\p{L}\d])(?:pdf|пдф)(?![\p{L}\d])/iu;
const justPdf = /(?:только|один)\s+(?:pdf|пдф)(?!\p{L})/iu;
const justWord = /(?:только|один)\s+(?:docx|word|ворд)(?!\p{L})/iu;
const unknownFormat =
  /(?<![\p{L}\d])(?:в\s+(?:excel|xlsx?|png|jpe?g|rtf|odt|pptx|txt)|формат[еа]?\s+(?:excel|xlsx?|doc|png|jpe?g|rtf|odt|pptx|txt))(?![\p{L}\d])/iu;
const explicit = /(?<!\p{L})(?:преобразуй|конвертируй|сконвертируй|экспортируй)(?!\p{L})/iu;
const sourceFormat =
  /(?<!\p{L})из\s+(?:(?:этого\s+)?(?:файла|документа)\s+)?(?:word|docx|ворда|pdf|пдф|txt)(?!\p{L})/giu;

function conversionIntent(text: string) {
  if (!convert.test(text)) return;
  if (unknownFormat.test(text)) return { kind: 'unsupported' } as const;
  const target = /\sв\s+(?:формат\s+)?(?=(?:pdf|пдф|word|ворд|docx)(?!\p{L}))/iu.exec(text);
  const names = (target ? text.slice(target.index + target[0].length) : text).replace(
    sourceFormat,
    '',
  );
  const formats: ExchangeFormat[] = [];
  if (word.test(names) && !justPdf.test(names)) formats.push('docx');
  if (pdf.test(names) && !justWord.test(names)) formats.push('pdf');
  if (formats.length || explicit.test(text)) return { kind: 'convert', formats } as const;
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
  disclosed(work: QueueHandlerInput): boolean;
}) {
  const select = documentAccess(options.storage, options.adapter);
  return async (
    work: QueueHandlerInput,
    question: ContextMessage,
  ): Promise<QueueCompletion | null> => {
    const intent = conversionIntent(unquotedParts(question.text).join(' '));
    if (!intent) return null;
    const source = await select(work, question, () => options.disclosed(work));
    if (!source) return null;
    const beginAt = performance.now();
    const usage = createAttemptSummary();
    function finish(result: AgentLoopOutcome): QueueCompletion {
      const summary = usage.snapshot(Math.max(0, Math.round(performance.now() - beginAt)));
      work.recordTrace({ summary, model: { name: null, invoked: 'no' } });
      return { outcome: 'completed', result: { ...result, summary } };
    }
    const answer = (text: string) => finish({ kind: 'complete', text });
    const current = () => work.isCurrent() && !work.signal.aborted && source.current();
    if (!options.disclosed(work)) return answer(describeDocumentProblem('not_disclosed'));
    if (!current()) return { outcome: 'interrupted' };
    if (intent.kind === 'unsupported') return answer('Доступные форматы результата — Word и PDF.');
    if (!intent.formats.length) return answer('В каком формате прислать документ — Word или PDF?');
    const selected = await source.fetch(work.signal);
    if (!current() || selected.kind === 'question_unavailable') return { outcome: 'interrupted' };
    if (selected.kind !== 'found') return answer(describeDocumentProblem(selected.kind));
    const { ids } = source;
    const { verify } = selected;

    const progress = documentRequestStore(options.storage, work.scope, work.jobId);
    const fingerprint = createHash('sha256')
      .update(question.text)
      .update('\0')
      .update(selected.file.name)
      .update('\0')
      .update(selected.file.bytes)
      .digest('hex');
    if (!progress.begin(source.ids.at(-1)!, fingerprint)) {
      progress.clear();
      return answer('Содержимое выбранного файла изменилось. Повтори просьбу для новой редакции.');
    }
    function output(text: string): QueueCompletion {
      return {
        ...answer(text),
        durableDocument: true,
        document: progress.publication(),
        toolSourceIds: ids,
        toolResultsCurrent: source.current,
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
    let result;
    try {
      result = await options.converter(
        selected.file,
        { formats: intent.formats },
        {
          signal: work.signal,
          timeMs: conversionTimeoutMs,
          start: () => current() && quota.start(),
        },
      );
    } finally {
      quota.release();
    }
    if (!current() || result.kind === 'cancelled') return { outcome: 'interrupted' };
    if (result.kind === 'quota_exhausted') {
      progress.clear();
      return finish({ kind: 'quota_exhausted' });
    }
    if (result.kind !== 'converted') {
      progress.clear();
      return answer(problemText(result.kind === 'inspected' ? 'invalid' : result.kind));
    }
    const files = result.files.filter(
      (file) => file.bytes.length > 0 && file.bytes.length <= maxDocumentBytes,
    );
    const errors = intent.formats.flatMap((format) => {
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
