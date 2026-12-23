import type { RuntimeTool } from '../tools/registry';
import type { ActionPublication } from '../core/message-router/action-answer';
import { readShownSelection, type ShownItem } from '../storage/shown-selections';
import { recordReplyCard, readReplyCard } from '../storage/reply-cards';
import { lifecycleBackend } from '../storage/lifecycle-store';
import {
  choicesForPlaces,
  placesText,
  usablePlaces,
  placeReply,
  selectionNumber,
} from '../tools/reply-cards';
import { actionReply, type ActionContext } from './chat-action';
import { replyPublication } from './reply-publication';

export function cardTools(ctx: ActionContext): RuntimeTool[] {
  const { storage, scope, question, adapter, capabilities } = ctx;
  const lifecycle = lifecycleBackend(storage);
  const lookup = () => {
    const shown = readShownSelection(
      storage,
      scope,
      question.id,
      question.userId,
      question.replyToMessageId,
    );
    if (!shown || !usablePlaces(shown.items)) return;
    if (
      !lifecycle.transaction(scope, (db) => {
        const id = db
          .prepare(
            `SELECT answer_id FROM reply_cards WHERE chat_id=? AND generation=?
        AND answer_id=(SELECT max(value) FROM json_each(?))`,
          )
          .pluck()
          .get(scope.chatId, scope.generation, JSON.stringify(shown.ids)) as number | undefined;
        return id === undefined || !!readReplyCard(db, scope, question.userId, id);
      })
    )
      return;
    return shown;
  };
  const unclear = () =>
    actionReply({
      text: 'Уточни место и адрес. Если выбираешь из списка, ответь на него с номером варианта.',
    });
  const id = 'reply-' + scope.generation + '-' + question.id;
  const request = {
    id,
    kind: 'publish',
    target: question.messageId,
    userId: question.userId,
  } as const;
  const tools: RuntimeTool[] = [
    {
      name: 'show_place_cards',
      access: 'write',
      requiredCapabilities: ['send', 'reply'],
      description:
        'Показать варианты публичных мест с номером, названием и адресом. Для текущей выдачи поиска передай в refs до пяти выданных меток мест в нужном порядке. Без refs покажу уже подтверждённую подборку. Действия «Подробнее» и «На карте» доступны при поддержке кнопок.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          refs: {
            type: 'array',
            items: { type: 'string', minLength: 1, maxLength: 90 },
            maxItems: 5,
          },
        },
      },
      async execute(args) {
        const refs = args.refs as string[] | undefined;
        const read = () => {
          if (!refs) return lookup();
          const places = ctx.currentPlaces();
          const items: ShownItem[] = [];
          for (const ref of refs) {
            const hits = places.filter((place) => place.itemId === ref);
            const item = hits[0];
            if (hits.length !== 1 || !item || !item.url) return;
            items.push({ ...item, itemId: item.url, position: items.length + 1 });
          }
          return usablePlaces(items) ? { items, ids: [] } : undefined;
        };
        const found = read();
        if (!found) return unclear();
        const { items, ids } = found;
        const text = placesText(items);
        const card = {
          items,
          buttons: !!adapter.onAction && capabilities.support.buttons === 'supported',
          until: Date.now() + 300_000,
        };
        const current = () =>
          Date.now() < card.until && JSON.stringify(read()) === JSON.stringify(found);
        const record = (
          db: import('better-sqlite3').Database,
          receipt: string,
          wording: string,
          buttons = card.buttons,
        ) => recordReplyCard(db, scope, receipt, question.id, wording, { ...card, buttons });
        if (!card.buttons) {
          const plain = (wording: string): ActionPublication => ({
            text: wording,
            withWording: plain,
            confirmed: (db, receipt) => record(db, receipt, wording),
          });
          return actionReply(plain(text), ids, current);
        }
        return replyPublication(
          ctx,
          {
            operation: 'card',
            target: question.id,
            question: question.id,
            text,
            ids,
            card,
            request: {
              ...request,
              purpose: 'card',
              text,
              choice: {
                version: 1,
                userId: question.userId,
                labels: choicesForPlaces(items),
                expiresAt: card.until,
              },
            },
          },
          {
            current,
            fallback: text,
            confirm: (db, receipt, _version, published) => record(db, receipt, published.text),
            fallbackConfirmed: (db, receipt, wording) => record(db, receipt, wording, false),
          },
        );
      },
    },
    {
      name: 'choose_place',
      access: 'write',
      requiredCapabilities: ['send', 'reply'],
      description:
        'Показать подробности или точку публичного места из уже показанного списка. Номер должен совпасть с выбором участника. Используй map только для просьбы показать, где находится место. При недоступности точки сохраню адрес или ссылку.',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['position', 'view'],
        properties: {
          position: { type: 'integer', minimum: 1, maximum: 5 },
          view: { type: 'string', enum: ['details', 'map'] },
        },
      },
      async execute(args) {
        const found = lookup();
        const item = found?.items.find((row) => row.position === args.position);
        if (!found || !item || selectionNumber(question.text) !== item.position) return unclear();
        const current = () => JSON.stringify(lookup()) === JSON.stringify(found);
        const map = args.view === 'map' && capabilities.support.map === 'supported';
        const { text, point } = placeReply(found.items, item, map);
        if (!point) return actionReply({ text }, found.ids, current);
        return replyPublication(
          ctx,
          {
            operation: 'map',
            target: question.id,
            question: question.id,
            text,
            ids: found.ids,
            request: { ...request, purpose: 'reply', text, ...point },
          },
          { current, fallback: text },
        );
      },
    },
  ];
  return tools;
}
