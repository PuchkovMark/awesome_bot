import type { AuthorizationContext } from '../contracts/index';
import { submittedQuestionnaireHint } from '../core/questionnaire/text';
import { toolAuthorization } from './authorization';
import type { RuntimeTool } from './registry';

/** Даже вызов со старыми аргументами может только показать способ подтверждения. */
export function participantProfileTool(principal: AuthorizationContext): RuntimeTool {
  return {
    name: 'save_participant_profile',
    description:
      'По просьбе сохранить готовую анкету показать способ подтверждения через /сохранить-анкету. Этот вызов ничего не записывает. Не обещай успех. При обсуждении, отрицании или цитате не вызывай. Аргументы не нужны.',
    access: 'write',
    parameters: {
      type: 'object',
      additionalProperties: false,
      properties: {
        source: { type: 'string', enum: ['current', 'reply'] },
        order: { type: 'string', maxLength: 4000 },
        fields: {
          type: 'array',
          maxItems: 32,
          items: {
            type: 'object',
            additionalProperties: false,
            required: ['field', 'value'],
            properties: {
              field: { type: 'string', maxLength: 100 },
              value: { type: 'string', maxLength: 600 },
            },
          },
        },
      },
    },
    async execute(_args, context) {
      const auth = toolAuthorization(context);
      if (!auth.allowed || auth.value !== principal)
        return { text: '{"status":"source_unavailable"}', outcome: 'denied' };
      return {
        text: '{"status":"confirmation_required"}',
        actionAnswer: { text: submittedQuestionnaireHint },
      };
    },
  };
}
