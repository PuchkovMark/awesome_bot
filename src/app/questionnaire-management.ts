import type { QuestionnaireRevision } from '../contracts/questionnaire';

const header =
  'Ответьте на это сообщение номером вопроса и новым ответом, например «2 Казань». Список действует 24 часа.';
const previousDeletionPrompt =
  'Удалить вашу анкету и её ответы из профиля этой беседы? Остальные данные профиля и сообщения в VK сохранятся. В течение 15 минут ответьте на это сообщение «Удалить» или «Оставить».';

const deletionHeader =
  'Удалить вашу анкету, заполненную по вопросам, и её ответы из профиля этой беседы?';
export function questionnaireDeletionPrompt(form: { submitted: boolean; removesPicture: boolean }) {
  return [
    deletionHeader,
    form.removesPicture && 'Прикреплённая к ней картинка тоже исчезнет.',
    form.submitted && 'Ответы, сохранённые отдельно, останутся в профиле.',
    'Остальные данные профиля и сообщения в VK сохранятся.',
    'В течение 15 минут ответьте на это сообщение «Удалить» или «Оставить».',
  ]
    .filter(Boolean)
    .join(' ');
}
export function isQuestionnaireManagementPrompt(text: string | undefined) {
  return (
    text === previousDeletionPrompt ||
    text?.startsWith(deletionHeader) === true ||
    text?.startsWith(header + '\n\n') === true
  );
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
