import type { ConnectionScope } from '../contracts';
import type { Storage } from '../storage/types';
import type { ContextMessage } from '../storage/context-types';

// Выбираем только имеющуюся в подготовленной истории пару «автор — вопрос бота».
// Содержимое не становится командой или источником для упаковки в файл.
export async function taskSubject(
  storage: Storage,
  scope: ConnectionScope,
  current: ContextMessage,
  quoted: ContextMessage | undefined,
  visible: readonly number[],
) {
  if (current.forwardedIds?.length || current.attachmentCount || current.id < 2) return;
  if (current.replyToMessageId && quoted?.role !== 'assistant') return;
  const [question, source, prior] = quoted
    ? storage.contextMessages.thread(scope, quoted.id, quoted.id, 2, 1)
    : await storage.contextMessages.page(scope, {
        cutoffId: current.id - 1,
        limit: 3,
        textLimit: 2048,
      });
  if (
    question?.role !== 'assistant' ||
    !question.text.includes('?') ||
    question.truncated ||
    source?.role !== 'user' ||
    source.userId !== current.userId ||
    source.senderBot ||
    source.truncated ||
    !source.text.trim() ||
    question.replyToMessageId !== source.messageId ||
    !visible.includes(question.id) ||
    !visible.includes(source.id) ||
    (!quoted && prior?.role === 'user' && prior.userId === current.userId)
  )
    return;
  return { ids: [source.id, question.id], data: { subject: source.text, question: question.text } };
}
