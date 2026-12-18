import type { Assistant, OwnerPart, OwnerRoute } from '../../storage/owner-vk-routing';
import type { VkIncoming } from './normalize';

export const assistantName = { harness: 'OpenClaw', bot: 'Пенёк', codex: 'Codex' };
const order: readonly Assistant[] = ['harness', 'bot', 'codex'];
export type Availability = Record<Assistant, boolean>;
const aliases: Record<string, Assistant> = {
  пенёк: 'bot',
  пенек: 'bot',
  penek: 'bot',
  codex: 'codex',
  кодекс: 'codex',
  openclaw: 'harness',
  опенкло: 'harness',
  опенклау: 'harness',
  openclo: 'harness',
};

export function directName(text: string): Assistant | undefined {
  const first = /^\s*([\p{L}]+)(?=$|[\s,:.!?–—-])/u.exec(text)?.[1]?.toLowerCase();
  return first && Object.hasOwn(aliases, first) ? aliases[first] : undefined;
}

export function ownerRecipient(m: VkIncoming, author: OwnerPart | undefined) {
  const name = directName(m.literalText ?? m.text);
  if (!m.hasReply && !m.reply) return name ?? 'harness';
  if (
    !author ||
    author.role === 'service' ||
    (name && author.role !== name) ||
    (author.role === 'codex' && !author.thread)
  )
    return null;
  return author.role;
}

export function availableRecipient(target: Assistant, ready: Availability) {
  if (ready[target]) return { step: target, target, candidate: null };
  const candidate = order.find((name) => ready[name]) ?? null;
  return { step: candidate ? ('offer' as const) : ('none' as const), target, candidate };
}

// Сравниваются неизменные идентификаторы вложений, а не временные ссылки VK.
export function ownerVersion(m: VkIncoming) {
  return JSON.stringify([
    m.peerId,
    m.authorId,
    m.cmid,
    m.timestamp,
    m.updatedAt ?? null,
    m.literalText ?? m.text,
    m.payload ?? null,
    !!m.hasForwarded,
    !!m.hasReply,
    m.reply?.cmid ?? null,
    m.reply?.authorId ?? null,
    m.attachments.map((a) => [a.kind, a.reference ?? null]),
  ]);
}

export function choice(m: VkIncoming, row: OwnerRoute) {
  if (m.hasForwarded || m.attachments.length || m.payload) return;
  const answer = (m.literalText ?? m.text).trim().toLowerCase().replace(/[.!]$/u, '').trim();
  if (/^(нет|отмена|отменить)$/u.test(answer)) return 'cancelled';
  if (row.step === 'offer' && answer === 'да') return row.candidate ?? undefined;
  if (row.step === 'ask' && Object.hasOwn(aliases, answer)) return aliases[answer];
  if (row.step === 'project' && /^[1-9]\d{0,2}$/u.test(answer)) return Number(answer) - 1;
}

export function penekText(raw: string) {
  const body =
    directName(raw) === 'bot' ? raw.trimStart().replace(/^[\p{L}]+[\s,:.!?–—-]*/u, '') : raw;
  return body || raw;
}

export function penekInput(m: VkIncoming, row: OwnerRoute): VkIncoming {
  const allowQuote = row.target === 'bot' && row.reply_author === 'bot';
  // Явное обращение не должно ломать разбор обычных команд.
  const raw = m.literalText ?? m.text;
  const body = penekText(raw);
  return {
    ...m,
    ownerRouted: true,
    ...(body !== raw &&
      body && { text: body, ...(m.literalText !== undefined && { literalText: body }) }),
    // Вложенная копия ответа не восстанавливает уже удалённый текст.
    ...(allowQuote && m.reply
      ? {
          reply: {
            cmid: m.reply.cmid,
            authorId: m.reply.authorId,
            date: m.reply.date,
            ...(m.reply.hasPhoto && { hasPhoto: true as const }),
            ...(m.reply.hasDocument && { hasDocument: true as const }),
          },
        }
      : { hasReply: false, reply: undefined }),
  };
}
