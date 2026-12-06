import type { UserId } from '../contracts/index';
import type { RuntimeTool } from '../tools/registry';
import type { LlmRequest, LlmToolDescription } from '../llm/types';

export function replyRecipient(options: {
  mention: boolean;
  material: ReadonlyMap<string, { messageIds: number[] }>;
  anchors: ReadonlyMap<string, UserId>;
  messageRef(ref: string): number | undefined;
  participantRef(ref: string): UserId | undefined;
  get(id: number): Promise<{ userId: UserId; messageId?: string } | null>;
}) {
  let visible = new Set<string>();
  function observe(request: LlmRequest, compact: boolean) {
    visible = new Set();
    for (const message of request.messages) {
      if (!message.text || (message.role !== 'tool' && message.role !== 'user')) continue;
      if (message.role === 'tool') {
        for (const match of message.text.matchAll(/ref_[0-9a-f]{18}/g)) visible.add(match[0]);
        continue;
      }
      const data = JSON.parse(message.text);
      if (data.kind !== 'untrusted_chat_data') continue;
      if (data.reply && options.material.has('reply')) visible.add('reply');
      if (data.current) {
        visible.add('current');
        for (const key of options.anchors.keys()) if (key.startsWith('mention')) visible.add(key);
      }
      if (compact && data.evidence) {
        for (const match of JSON.stringify(data.evidence).matchAll(/ref_[0-9a-f]{18}/g))
          visible.add(match[0]);
      }
    }
    if (!compact) for (const ref of options.material.keys()) visible.add(ref);
    return [...visible].some((ref) => ref !== 'current');
  }
  const tool: RuntimeTool = {
    name: 'respond_to',
    description:
      'Заверши ответ другому адресату по просьбе или по смыслу. Для reply укажи ref реплики из поиска, reply или history1, history2… по порядку от старых к новым. ' +
      (options.mention
        ? 'Для упоминания — однозначный ref участника, reply или mentionN. При тёзках уточни. '
        : '') +
      'Автору вопроса ответь обычным текстом.',
    access: 'write',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['kind', 'ref', 'text'],
      properties: {
        kind: { type: 'string', enum: options.mention ? ['message', 'participant'] : ['message'] },
        ref: { type: 'string', minLength: 1, maxLength: 64 },
        text: { type: 'string', minLength: 1, maxLength: 32000 },
      },
    },
    async execute(args) {
      const denied = {
        text: '{"clarify":"Уточни адресата по цитате или упоминанию."}',
        outcome: 'denied' as const,
      };
      const ref = String(args.ref),
        text = String(args.text).trim();
      if (!text || !visible.has(ref)) return denied;
      if (args.kind === 'participant' && options.mention) {
        const user = options.anchors.get(ref) ?? options.participantRef(ref);
        if (user)
          return {
            text: '{}',
            addressedAnswer: {
              kind: 'addressed_answer',
              text,
              target: { kind: 'participant', user },
            },
          };
      }
      if (args.kind === 'message') {
        const id = options.material.get(ref)?.messageIds[0] ?? options.messageRef(ref);
        const row = id === undefined ? null : await options.get(id);
        if (id !== undefined && row?.messageId)
          return {
            text: '{}',
            addressedAnswer: {
              kind: 'addressed_answer',
              text,
              target: {
                kind: 'message',
                id,
                messageId: row.messageId,
                user: row.userId,
                allowMention: options.mention,
              },
            },
          };
      }
      return denied;
    },
  };
  const { name, description, parameters } = tool;
  const schema: LlmToolDescription = { name, description, parameters };
  return { tool, schema, observe };
}
