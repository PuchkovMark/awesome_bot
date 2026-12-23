import type { PersonaReplies } from '../../src/contracts/persona-reply';

function opening(kind: string, context?: string) {
  if (kind === 'invitation') return 'Расскажите о себе, если хотите.\n';
  if (kind !== 'greeting') return '';
  if (context === 'returning') return 'С возвращением!\n';
  if (context === 'group') return 'Всем привет! Добро пожаловать в беседу!\n';
  return 'Привет! Добро пожаловать в беседу!\n';
}

/** Для проверок доставки, которым нужен неизменный контрольный текст. */
export const existingWording: PersonaReplies = async (input) => ({
  origin: 'model',
  chatId: input.chatId,
  version: { area: 'global', kind: 'persona', key: 'max', version: 1 },
  text: input.submission
    ? questionnaireAnswer(input.submission)
    : input.kind === 'voiceClarify'
      ? 'Повторите неразборчивый фрагмент или напишете текстом?'
      : opening(input.kind, input.context) + input.text,
  current: () => !input.signal?.aborted && input.current?.() !== false,
});

function questionnaireAnswer(receipt: NonNullable<Parameters<PersonaReplies>[0]['submission']>) {
  switch (receipt.outcome) {
    case 'saved':
      return `Сохранил анкету в профиль автора. Записано полей — ${receipt.recorded}.`;
    case 'partial':
      return `Анкета сохранена частично. Записано полей — ${receipt.recorded}.`;
    case 'duplicate':
      return 'Повторно ничего не записал.';
    case 'denied':
      return 'Не удалось проверить доступ.';
    case 'unknown':
      return 'Результат записи анкеты подтвердить не удалось.';
    case 'empty':
      return 'Не удалось разобрать поля анкеты.';
  }
}
