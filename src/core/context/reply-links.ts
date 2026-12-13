import type { ContextMessage } from '../../storage/context-types';

// Один экземпляр на снимок одного чата. Цитата и свидетельство могут попасть в него
// раньше своих детей, обычная история добавляется от новых реплик к старым.
export function createReplyWindow() {
  const visible = new Map<string, { message: ContextMessage; line: string }>();
  const children = new Map<string, ContextMessage[]>();
  const named = new Set<number>();
  const fields = new Map<number, string>();

  function prepare(message: ContextMessage) {
    const additions = new Map<number, string>();
    const parents = new Set<number>();
    function connect(parent: ContextMessage, child: ContextMessage, line: string) {
      if (parent.chatId !== child.chatId || parent.id >= child.id) return;
      if (!named.has(parent.id)) {
        parents.add(parent.id);
        additions.set(parent.id, ',"line":' + JSON.stringify(line));
      }
      additions.set(
        child.id,
        (additions.get(child.id) ?? '') + ',"replyTo":' + JSON.stringify(line),
      );
    }
    const waiting = children.get(message.messageId) ?? [];
    const line = 'line' + (visible.size + 1);
    for (const child of waiting) connect(message, child, line);
    const target = message.replyToMessageId;
    const parent = target && visible.get(target);
    if (parent) connect(parent.message, message, parent.line);

    return {
      bytes: Buffer.byteLength([...additions.values()].join('')),
      include() {
        visible.set(message.messageId, { message, line });
        children.delete(message.messageId);
        if (target && !parent) {
          const replies = children.get(target) ?? [];
          replies.push(message);
          children.set(target, replies);
        }
        for (const id of parents) named.add(id);
        for (const [id, extra] of additions) fields.set(id, (fields.get(id) ?? '') + extra);
      },
    };
  }

  function apply(id: number, json: string) {
    const extra = fields.get(id);
    return extra ? json.slice(0, -1) + extra + '}' : json;
  }
  return { prepare, apply };
}
