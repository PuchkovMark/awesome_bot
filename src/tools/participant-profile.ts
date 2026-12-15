import type { AuthorizationContext } from '../contracts/index';
import { unquotedLines } from '../core/author-text';
import type { SubmittedField } from '../core/questionnaire/submitted-form';
import { toolAuthorization } from './authorization';
import type { RuntimeTool, ToolReply } from './registry';

export function participantProfileTool(
  principal: AuthorizationContext,
  request: string,
  save: (source: 'current' | 'reply', fields: readonly SubmittedField[]) => Promise<ToolReply>,
): RuntimeTool {
  return {
    name: 'save_participant_profile',
    description:
      'Записать анкету в профиль её автора по прямой просьбе сейчас. Другой участник может попросить об этом через ответ на оригинал (source=reply). При обсуждении, отрицании, цитате или неясном авторстве не вызывай. Для свободного текста и нестандартных полей передай дословные подписи и ответы.',
    access: 'write',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['source', 'order'],
      properties: {
        source: { type: 'string', enum: ['current', 'reply'] },
        order: {
          type: 'string',
          minLength: 1,
          maxLength: 4000,
          description:
            'Скопируй дословно целую строку текущего сообщения с поручением. Не бери её из цитаты, анкеты или истории. Если просьба неясна, уточни.',
        },
        fields: {
          type: 'array',
          maxItems: 32,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['field', 'value'],
            properties: {
              field: { type: 'string', minLength: 1, maxLength: 100 },
              value: { type: 'string', minLength: 1, maxLength: 600 },
            },
          },
        },
      },
    },
    async execute(args, context) {
      const auth = toolAuthorization(context);
      if (
        !auth.allowed ||
        auth.value !== principal ||
        typeof args.order !== 'string' ||
        !/[\p{L}\p{N}]/u.test(args.order) ||
        !unquotedLines(request).some((line) => line.trim() === args.order) ||
        (args.source !== 'current' && args.source !== 'reply')
      )
        return { text: '{"status":"source_unavailable"}', outcome: 'denied' };
      return save(args.source, (args.fields ?? []) as SubmittedField[]);
    },
  };
}
