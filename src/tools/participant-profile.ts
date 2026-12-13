import type { SubmittedField } from '../core/questionnaire/submitted-form';
import type { RuntimeTool, ToolReply } from './registry';

export function participantProfileTool(
  save: (source: 'current' | 'reply', fields: readonly SubmittedField[]) => Promise<ToolReply>,
): RuntimeTool {
  return {
    name: 'save_participant_profile',
    description:
      'По просьбе участника сохранить собственную анкету автора выбранного сообщения в профиль этой беседы. Для анкеты, на которую ответили, передай source=reply. Поля с подписями и номерами будут прочитаны целиком. Для свободного текста можно предложить дословные поля. Сохраняй только по явной просьбе.',
    access: 'write',
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['source'],
      properties: {
        source: { type: 'string', enum: ['current', 'reply'] },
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
    execute: (args) =>
      save(args.source as 'current' | 'reply', (args.fields ?? []) as SubmittedField[]),
  };
}
