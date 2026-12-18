import type { QuestionnaireRevision } from '../contracts/questionnaire';

const header =
  'Ответьте на это сообщение номером вопроса и новым ответом, например «2 Казань». Список действует 24 часа.';
export const questionnaireDeletionPrompt =
  'Удалить вашу анкету и её ответы из профиля этой беседы? Остальные данные профиля и сообщения в VK сохранятся. В течение 15 минут ответьте на это сообщение «Удалить» или «Оставить».';

export function isQuestionnaireManagementPrompt(text: string | undefined) {
  return text === questionnaireDeletionPrompt || text?.startsWith(header + '\n\n') === true;
}

export function questionnaireEditorParts(questions: QuestionnaireRevision['questions']) {
  if (!questions.length) return [];
  return [
    {
      text: header + '\n\n' + questions.map((q) => q.position + '. ' + q.text).join('\n'),
      first: questions[0]!.position,
      last: questions.at(-1)!.position,
    },
  ];
}
