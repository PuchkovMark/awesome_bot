import { unquotedParts } from '../author-text';

export const questionnairePhotoHint =
  'Чтобы прикрепить картинку, отправьте /анкета фото с одним своим фото и подтвердите выбор.';
export const completedQuestionnaireActions =
  'Посмотреть — /анкета показать. Исправить ответ — /анкета изменить. Удалить анкету — /анкета удалить. ' +
  questionnairePhotoHint;

export const privateQuestionnaireHint =
  'Чтобы заполнить анкету, отправьте /анкета в нужной беседе.';

export const privateQuestionnaireViewHint =
  'Укажите ID беседы, например /анкета показать vk:2000000001. Добавьте упоминание, чтобы посмотреть анкету другого участника.';

export const questionnaireInvitationWarning =
  'Ваши ответы увидят все участники этой беседы. Ответьте на сообщение с вопросами одним сообщением. Любой вопрос можно пропустить.';

export function isQuestionnaireInvitationWarning(text: string | undefined) {
  return (
    text !== undefined &&
    (text.includes(questionnaireInvitationWarning) ||
      (text.includes('Хотите заполнить анкету знакомства?') &&
        text.endsWith('Чтобы открыть анкету, отправьте /анкета')))
  );
}

export const questionnairePresentationQuestion =
  'Опубликовать ваше представление в этой беседе? Ответьте «Представить» или «Не представлять» на это сообщение. Также можно отправить /анкета представить.';

export function questionnaireListText(
  pairs: readonly { readonly question: string; readonly answer: string }[],
  heading: string,
) {
  return [heading, ...pairs.map(({ question, answer }) => `${question}\n${answer}`)].join('\n\n');
}

export const saveSubmittedQuestionnaire = '/сохранить-анкету';
export const submittedQuestionnaireHint =
  'Анкету не сохранял. Выбери исходное сообщение участника с анкетой в этой беседе и отправь через «Ответить» отдельную команду ' +
  saveSubmittedQuestionnaire;

export function isSaveSubmittedQuestionnaire(text: string) {
  return text.trim().toLowerCase() === saveSubmittedQuestionnaire;
}

export const ownQuestionnaireView = '/анкета показать';
export const otherQuestionnaireView = ownQuestionnaireView + ' @участник';
export const memberQuestionnaireHint =
  'Чтобы увидеть анкету, отправьте ' +
  otherQuestionnaireView +
  '. После @ выберите человека из подсказок VK. Свою анкету можно открыть командой ' +
  ownQuestionnaireView +
  '.';

// Проверяем только вывод модели после поиска участников без проверки статуса анкеты.
// Ни наличие имени, ни пустой список интересов не подтверждают пустую анкету.
export function unsupportedEmptyQuestionnaire(answer: string) {
  return unquotedParts(answer).some((part) =>
    part
      .split(/[.!?\n]/u)
      .some(
        (sentence) =>
          /(?<!\p{L})анкет[а-я]*(?!\p{L})/iu.test(sentence) &&
          /(?<!\p{L})(?:пуст(?:а|о|ая)?|только имя|одно имя|нет (?:данных|ответов|анкеты)|анкеты нет|ничего нет|не (?:заполнена|указано|наш[её]л))(?!\p{L})/iu.test(
            sentence,
          ),
      ),
  );
}

export function questionnaireGuidance(group: boolean) {
  const command = group
    ? `Для просмотра своей анкеты — ${ownQuestionnaireView}, чужой — ${otherQuestionnaireView} с настоящим упоминанием. Для записи готового текста или фото — отдельная команда ${saveSubmittedQuestionnaire} через «Ответить» на оригинал в этой беседе.`
    : privateQuestionnaireViewHint + ' Сохранение присланной анкеты доступно только в беседе.';
  return (
    '\n' +
    command +
    ' Если для просмотра не хватило данных, уточни беседу или участника. Не ищи ответы в переписке. participant_search находит человека, не читает анкету. По имени и интересам нельзя судить о заполнении.' +
    ' Вопрос, проверка и разбор анкеты ничего не записывают. Не заявляй о записи данных в профиль. Остальные команды сверяй по справке.'
  );
}

// Проверяем только явные команды в готовом ответе. О намерении участника они не говорят.
export function invalidQuestionnaireSyntax(answer: string, group: boolean) {
  for (const match of answer.matchAll(
    /(?<![\p{L}\p{N}/])\/[\p{L}_-]*анкет[\p{L}_-]*(?![\p{L}_-])/giu,
  )) {
    const command = match[0].toLowerCase();
    if (group && command === saveSubmittedQuestionnaire) {
      if (/^\s+(?:@|\[id|vk:)/iu.test(answer.slice(match.index + match[0].length))) return true;
      continue;
    }
    if (command !== '/анкета') return true;
    const args =
      answer
        .slice(match.index + match[0].length)
        .split(/[\r\n.,;:!?»`]|\s+[—–-]\s+/u)[0]
        ?.trim() ?? '';
    if (!group) {
      if (
        !/^показать\s+vk$/iu.test(args) ||
        !/^\s+показать\s+vk:\d+/iu.test(answer.slice(match.index + match[0].length))
      )
        return true;
    } else if (
      args &&
      !/^(?:показать(?:\s+(?:@[\p{L}\p{N}_.-]+|\[id\d+\|[^\]]+\]))?|фото(?:\s+(?:снять|[1-3]))?|пауза|отмена|вопросы|изменить|удалить|представить|@id\d+|\[id\d+\|[^\]]+\])$/iu.test(
        args,
      )
    )
      return true;
  }
  return false;
}
