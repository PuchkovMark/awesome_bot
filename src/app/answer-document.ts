import { createHash } from 'node:crypto';
import { longTaskStore } from '../storage/long-task-store';
import { recapRequestStore } from '../storage/recap-request-store';
import { createAttemptSummary } from '../core/agent-loop/summary';
import { vkAnswerFits, vkMessageLength } from '../channels/vk/outbound-text';
import {
  maxDocumentBytes,
  type DocumentOutput,
  type DocumentPublication,
} from '../contracts/message-document';
import type { ParticipantMention } from '../contracts/adapter';
import type { ChannelAdapter, ConnectionScope, UserId } from '../contracts/index';
import type { QueueSettlement } from '../core/chat-queue/types';
import { conversionTimeoutMs, type DocumentConverter } from '../documents/converter';
import { documentRequestStore } from '../storage/document-request-store';
import type { Storage } from '../storage/types';

interface AnswerOptions {
  signal: AbortSignal;
  converter?: DocumentConverter;
  start?: () => boolean | 'quota_exhausted';
  timeMs?: number;
  caption?: string;
  format?: 'pdf' | 'txt';
  prefix?: string;
}
const sentences = new Intl.Segmenter('ru', { granularity: 'sentence' });
const captionMarkup = /\*\*|__|`|^#{1,6}\s|\]\(/mu;
const unavailable = 'Не удалось подготовить файл с полным ответом.';
const quotaNotice = 'Лимит обработки документов исчерпан. Полный ответ не удалось приложить.';

// Берём только целое предложение, без оборванного числа или ссылки.
function firstConclusion(text: string) {
  const fragment = text.slice(0, 4096).replace(/([.!?…][»”)]?)\s+(?=https?:\/\/)/giu, '$1\n');
  for (const { segment } of sentences.segment(fragment)) {
    const line = segment.trim();
    if (/^\d+[.)]$/u.test(line) || captionMarkup.test(line)) continue;
    if (line.length > 400 || !/[.!?…][»”)]?$/u.test(line) || /^https?:\/\//iu.test(line)) continue;
    return line;
  }
}

export function taskCaption(title: string, conclusion: string) {
  const result = conclusion.trim();
  const summary =
    result.length <= 400 && !captionMarkup.test(result) ? result : firstConclusion(result);
  const inside = 'В файле — «' + title + '», все разделы и выводы.';
  return summary ? summary + '\n' + inside : inside;
}

export function answerCaption(text: string, caption?: string) {
  if (caption?.trim() && caption.length <= 600 && vkAnswerFits(caption))
    return caption.trim().toWellFormed();
  const first = text.slice(0, 4096).split(/\r?\n/u, 1)[0]!.trim();
  const topic =
    first.length <= 120 && first && !/[.!?…]$/u.test(first) && !captionMarkup.test(first)
      ? first
      : undefined;
  const inside = topic
    ? 'В файле — ' + topic + '.'
    : /https?:\/\//iu.test(text)
      ? 'В файле — полный ответ со ссылками.'
      : 'В файле — полный ответ.';
  const summary = firstConclusion(text);
  return summary ? summary + '\n' + inside : inside;
}

export async function answerDocument(
  text: string,
  options: AnswerOptions,
): Promise<{ text: string; file?: DocumentOutput }> {
  const { signal, format, converter } = options;
  text = text.toWellFormed();
  if (!format && vkAnswerFits(text, options.prefix)) return { text };
  if (Buffer.byteLength(text) > maxDocumentBytes)
    return { text: 'Полный ответ превышает 8 МиБ. Уточни, какую часть подготовить.' };
  if (signal.aborted || !text.trim() || text.includes('\0')) return { text: unavailable };
  const started = options.start?.() ?? true;
  if (started !== true) return { text: started === 'quota_exhausted' ? quotaNotice : unavailable };
  const caption = answerCaption(text, options.caption);
  const file = { name: 'document.txt' as const, bytes: Buffer.from(text) };
  const controls = {
    signal,
    timeMs: Math.min(options.timeMs ?? conversionTimeoutMs, conversionTimeoutMs),
    start: () => !signal.aborted,
  };
  if (converter && format !== 'txt' && controls.timeMs > 0) {
    try {
      const result = await converter(file, { formats: ['pdf'] }, controls);
      if (result.kind === 'quota_exhausted') return { text: quotaNotice };
      if (result.kind === 'cancelled') return { text: unavailable };
      const pdf =
        result.kind === 'converted'
          ? result.files.find((f) => f.name === 'document.pdf')
          : undefined;
      if (signal.aborted) return { text: unavailable };
      if (
        pdf &&
        pdf.bytes.length <= maxDocumentBytes &&
        Buffer.from(pdf.bytes.subarray(0, 5)).toString() === '%PDF-' &&
        Buffer.from(pdf.bytes.subarray(-1024)).includes('%%EOF')
      )
        return { text: caption, file: pdf };
    } catch {
      // Временный отказ локального конвертера не меняет исходный текст.
    }
  }
  if (signal.aborted) return { text: unavailable };
  return {
    text: caption + (format === 'pdf' ? '\nPDF подготовить не удалось, прикладываю TXT.' : ''),
    file,
  };
}

export function prepareAnswer(options: {
  storage: Storage;
  channel: Pick<ChannelAdapter, 'capabilities'> & {
    answerPrefix(scope: ConnectionScope, mention?: ParticipantMention): string;
  };
  documents?: { converter: DocumentConverter; disclosed(work: QueueSettlement): boolean };
}) {
  return async (
    work: QueueSettlement,
    text: string,
    input: {
      userId: UserId;
      mention?: ParticipantMention;
      caption?: string;
      format?: 'pdf' | 'txt';
      createdText?: DocumentPublication;
      incompatible: boolean;
      sourceIds: readonly number[];
      longTask: boolean;
    },
  ): Promise<{
    text: string;
    document?: DocumentPublication;
    fallbackText?: string;
    fallbackLimit?: number;
    incomplete?: true;
  } | null> => {
    const prefix = options.channel.answerPrefix(work.scope, input.mention);
    if (input.createdText) {
      // Сохраняем исходный файл и ключ публикации. Безопасный запасной текст
      // берём из готовых байтов, а не из подписи об успешном создании.
      const document = input.createdText;
      const file = document.files[0]!.file;
      const fallbackLimit = vkMessageLength.value - Buffer.byteLength(prefix);
      if (file.bytes.byteLength > fallbackLimit) return { text, document };
      const copy = Buffer.from(file.bytes).toString('utf8');
      const explained = 'Не получилось загрузить файл. Полный текст ниже.\n' + copy;
      return {
        text,
        document,
        fallbackText: Buffer.byteLength(explained) <= fallbackLimit ? explained : copy,
        fallbackLimit,
      };
    }
    if (!input.format && vkAnswerFits(text, prefix)) return { text };
    if (input.incompatible)
      return {
        incomplete: true,
        text: 'Не удалось совместить полный текст и выбранные вложения в одном сообщении.',
      };
    const { scope, jobId, signal, route } = work;
    if (!jobId || !route || route.kind === 'initiative') return null;
    const docs = options.documents;
    if (!docs || !docs.disclosed(work))
      return { incomplete: true, text: 'Отправка полного ответа в файле в этом чате недоступна.' };
    const current = () => !signal.aborted && work.isCurrent() && docs.disclosed(work);
    const state = await options.channel
      .capabilities({ chatId: scope.chatId, userId: input.userId })
      .catch(() => undefined);
    if (!current()) return null;
    if (
      state?.context.chatId !== scope.chatId ||
      (state.context.userId !== undefined && state.context.userId !== input.userId) ||
      state.support.uploadDocument !== 'supported'
    )
      return { incomplete: true, text: 'Отправка полного ответа в файле в этом чате недоступна.' };
    const progress = documentRequestStore(options.storage, scope, jobId);
    // При сбое VK можно выйти за порог удобного чтения, но не за размер
    // одного сообщения. У готового плана свой порядок повторной доставки.
    const prepared = (caption: string) => ({
      text: caption,
      document: progress.publication(),
      ...(!input.longTask &&
        Buffer.byteLength(prefix + text) <= vkMessageLength.value && {
          fallbackText: text.toWellFormed(),
          fallbackLimit: vkMessageLength.value - Buffer.byteLength(prefix),
        }),
    });
    const digest =
      'answer:' +
      createHash('sha256')
        .update(text)
        .update(JSON.stringify([input.format, input.caption, input.mention]))
        .digest('hex');
    const saved = progress.read();
    if (saved) {
      if (saved.fingerprint !== digest) return null;
      if (saved.result_text !== null) return prepared(saved.result_text);
    }
    if (
      !progress.beginAnswer(work.messageId, digest, {
        sourceIds: input.sourceIds,
        longTask: input.longTask,
      })
    )
      return null;
    const timeMs = Math.floor(
      Math.min(conversionTimeoutMs, (work.deadline ?? Infinity) - performance.now() - 4000),
    );
    const answer = await answerDocument(text, {
      signal,
      timeMs,
      prefix,
      converter: docs.converter,
      start: () => current() && progress.startAnswer(route),
      ...(input.format && { format: input.format }),
      ...(input.caption && { caption: input.caption }),
    });
    if (!current()) return null;
    if (!answer.file) {
      progress.clear();
      return { text: answer.text, incomplete: true };
    }
    progress.result(answer.text, [answer.file]);
    return prepared(answer.text);
  };
}

// При возобновлении уже начатой публикации сверяем квитанцию без повторной генерации или действий.
export function recoverPreparedAnswer(
  storage: Storage,
  disclosed?: (work: QueueSettlement) => boolean,
) {
  return (
    work: import('../core/chat-queue/types').QueueHandlerInput,
  ): import('../core/chat-queue/types').QueueCompletion | undefined => {
    const progress = documentRequestStore(storage, work.scope, work.jobId);
    const binding = progress.answerBinding();
    if (!binding) return;
    const row = progress.read();
    if (binding.longTask && row?.result_text === null) return;
    const task = binding.longTask ? longTaskStore(storage, work.scope, work.jobId) : undefined;
    // Повтор файла не входит в цикл модели и не перечитывает рабочие разделы.
    // Даже при потере квитанции используем только исходный идентификатор отправки.
    const current = task
      ? () => task.read()?.state === 'ready' && !!disclosed?.(work)
      : binding.current;
    if (
      !row?.result_text ||
      !binding.current() ||
      !current() ||
      (task ? work.longTurn === undefined : row.attempted_at === null && !binding.heldForAuthor)
    )
      return { outcome: 'interrupted' };
    return {
      outcome: 'completed',
      result: {
        kind: 'complete',
        text: row.result_text,
        summary: row.attempts_json
          ? JSON.parse(row.attempts_json)
          : createAttemptSummary().snapshot(0),
      },
      toolResultsCurrent: current,
      toolSourceIds: binding.sourceIds,
      ...(recapRequestStore(storage, work.scope, work.jobId).read() && {
        durableRecap: true as const,
      }),
      ...(task ? { longTaskFinal: true as const } : { durableDocument: true as const }),
      document: progress.publication(),
    };
  };
}
