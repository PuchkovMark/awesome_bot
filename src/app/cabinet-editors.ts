import { personalGreetingKey } from '../core/greetings/text';
import { questionnaireStore } from '../storage/questionnaire-store';
import { chatPassportStore } from '../storage/chat-passport-store';
import type { ControlContext } from './cabinet-controls';

export function editors({ options, scope, tx }: ControlContext) {
  const template = tx.greetingTemplate();
  const custom = template?.ref.area === 'local' && template.ref.key === personalGreetingKey;
  return {
    welcomeText: custom ? template.text : null,
    legacyGreeting: !!template && !custom,
    questions:
      questionnaireStore(options.storage)
        .current(scope)
        ?.questions.map((q) => q.text) ?? [],
    passport: [...chatPassportStore(options.storage).read(scope)],
  };
}
