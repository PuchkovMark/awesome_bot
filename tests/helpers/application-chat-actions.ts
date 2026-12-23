import { vi } from 'vitest';
import * as channels from '../../src/app/bot-channel';
import type {
  ActionCapability,
  ActionPort,
  ActionResult,
  ChatAction,
  ChatChoice,
} from '../../src/contracts/index';
import { fixture } from './application-response-fixture';
import type { PersonaReplies } from '../../src/contracts/persona-reply';
import { existingWording } from './persona-replies';

export function actionWording() {
  return vi.fn<PersonaReplies>(async (input) =>
    existingWording({
      ...input,
      text: (input.kind === 'action' ? 'Сверимся!\n' : '') + input.text,
    }),
  );
}

export const toolCall = (name: string, params: unknown = {}, id = name) => ({
  kind: 'tool_calls' as const,
  calls: [{ id, name, arguments: JSON.stringify(params) }],
  text: null,
  usage: { input: 1, output: 1 },
});

/** Подмена только транспорта. Журналирование, выбор схем, очередь и лимиты остаются настоящими. */
export async function actionFixture(
  caps: readonly ActionCapability[],
  options: Parameters<typeof fixture>[0] = {},
) {
  const requests: ChatAction[] = [];
  const reactionChoices = [{ id: 2, label: 'Спасибо' }];
  const stickerChoices = [{ id: 42, label: 'Ёлка' }];
  let serial = 900;
  let handler: ((choice: ChatChoice) => Promise<void>) | undefined;
  const answers: (ActionResult | ((request: ChatAction) => ActionResult))[] = [];
  const port: ActionPort = {
    async perform(_scope, request, allow) {
      if (!(await allow())) return { status: 'rejected' };
      requests.push(request);
      const result = answers.shift();
      if (result) return typeof result === 'function' ? result(request) : result;
      return {
        status: 'confirmed',
        version: (request.version ?? 0) + 1,
        messageId:
          request.kind === 'publish' || request.kind === 'sticker'
            ? String(++serial)
            : (request.target ?? String(serial)),
      };
    },
  };
  const original = channels.createBotChannel;
  const spy = vi.spyOn(channels, 'createBotChannel').mockImplementation((...args) => {
    const channel = original(...args);
    const extended = {
      ...channel,
      actions: port,
      onAction(receive: (choice: ChatChoice) => Promise<void>) {
        handler = receive;
      },
      async capabilities(...args: Parameters<typeof channel.capabilities>) {
        const snap = await channel.capabilities(...args);
        return {
          ...snap,
          reactionChoices,
          stickerChoices,
          support: {
            ...snap.support,
            ...Object.fromEntries(caps.map((cap) => [cap, 'supported'])),
          },
        };
      },
    };
    return extended;
  });
  try {
    const f = await fixture({ toolMode: 'standard', modelContextTokens: 32768, ...options });
    return {
      ...f,
      requests,
      reactionChoices,
      stickerChoices,
      answers,
      async choose(event: ChatChoice) {
        if (!handler) throw Error('Нет регистрации кнопок');
        await handler(event);
      },
      async close() {
        try {
          await f.close();
        } finally {
          spy.mockRestore();
        }
      },
    };
  } catch (error) {
    spy.mockRestore();
    throw error;
  }
}
