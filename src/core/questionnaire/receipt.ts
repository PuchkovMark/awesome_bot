import type { SubmissionReceipt } from '../../contracts/persona-reply';

// Если модель не смогла сформулировать ответ, сообщаем только итог проверки.
export function submissionResult(receipt: SubmissionReceipt) {
  switch (receipt.outcome) {
    case 'saved':
      return 'Анкета сохранена. Записано полей — ' + receipt.recorded + '.';
    case 'partial':
      return 'Анкета сохранена частично. Записано полей — ' + receipt.recorded + '.';
    case 'duplicate':
      return 'Повторно ничего не записал.';
    case 'empty':
      return 'Не удалось разобрать ответы. Укажите номера вопросов или подписи полей.';
    case 'denied':
      return 'Не удалось подтвердить доступ к анкете.';
    case 'unknown':
      return 'Не удалось подтвердить запись. Проверить анкету можно командой /анкета показать.';
  }
}

export function missingAnswers(positions: readonly number[]) {
  return positions.length ? ' Можно дополнить по номеру — ' + positions.join(', ') + '.' : '';
}

const directions: Record<SubmissionReceipt['outcome'], string> = {
  saved: 'Подтверди запись полей анкеты. Не заявляй о заполнении всех вопросов.',
  partial: 'Сообщи о частичной записи анкеты. Обязательно укажи «частично».',
  duplicate: 'Повторная команда. Сообщи, что повторно ничего не записал.',
  empty: 'Не удалось распознать пригодные поля. Укажи причину без предположений о данных.',
  denied: 'Запись не разрешена. Объясни, что не удалось проверить доступ.',
  unknown: 'Исход записи неизвестен. Укажи, что подтверждения нет. Не предлагай повторить.',
};

export function receiptInstruction(receipt: SubmissionReceipt) {
  return [
    directions[receipt.outcome],
    'Одна короткая фраза без вопроса, приветствия и других действий. Не перечисляй сведения участника.',
    'recorded' in receipt
      ? 'Вместо количества записанных полей вставь {{data}} ровно один раз. Согласуй с числом recorded. Не добавляй чисел самостоятельно.'
      : 'Не добавляй подстановок, чисел или утверждений об успешной записи.',
  ].join(' ');
}

// Проверяется только ответ модели. Эти признаки никогда не выбирают действие по тексту участника.
const change =
  /(?<!\p{L})(?:сохранил[аи]?|сохранен[аоы]?|записал[аи]?|записан[аоы]?|добавил[аи]?|добавлен[аоы]?|обновил[аи]?|обновлен[аоы]?|внес(?:л[аи])?|внесен[аоы]?|вбил[аи]?|занес(?:л[аи])?|занесен[аоы]?|зафиксировал[аи]?|зафиксирован[аоы]?|запомнил[аи]?|принял[аи]?|прикрепил[аи]?|прикреплен[аоы]?|заполнил[аи]?|заполнен[аоы]?|вписал[аи]?|принят[аоы]?|разместил[аи]?|сохраняю|записываю|добавляю)(?!\p{L})/u;
const normalized = (text: string) =>
  text
    .normalize('NFKC')
    .toLowerCase()
    .replaceAll('ё', 'е')
    .replaceAll(/\p{Cf}/gu, '');

export function unconfirmedSubmission(text: string) {
  const words = normalized(text);
  if (
    !/(?:анкет|профил|опросник|карточк[ауеи] участник|(?:твои|ваши) (?:данные|ответы)|в (?:мою )?баз[уе])/u.test(
      words,
    )
  )
    return /^(?:(?:готово|все|я|уже)[,! ]+)*(?:записал|сохранил|внес|зафиксировал)[аи]?(?: все)?[.! ]*$/u.test(
      words,
    );
  const assertions = words.replace(
    /(?<!\p{L})не\s+(?:сохранил[аи]?|записал[аи]?|сохранен[аоы]?|записан[аоы]?|добавил[аи]?|внес(?:л[аи])?|обновил[аи]?)(?!\p{L})/gu,
    '',
  );
  return (
    change.test(assertions) ||
    /(?<!\p{L})(?:запомню|сохраню|запишу|внесу|заполню)(?!\p{L})/u.test(assertions) ||
    /(?:уже в (?:базе|профиле)|теперь в (?:базе|профиле)|успешно|готово|все на месте|запись завершена)/u.test(
      assertions,
    )
  );
}

export function renderReceipt(receipt: SubmissionReceipt, raw: string) {
  const parts = raw.split('{{data}}');
  const words = normalized(parts.join(' '));
  if (/[^а-я .,!—–-]/u.test(words) || words.length > 140) return;
  if ('recorded' in receipt) {
    if (
      parts.length !== 2 ||
      !Number.isInteger(receipt.recorded) ||
      receipt.recorded < 1 ||
      receipt.recorded > 32
    )
      return;
    if (
      !/(?:^| )(?:сохранил[аи]?|сохранен[аоы]?|записал[аи]?|записан[аоы]?|внес(?:л[аи])?|внесен[аоы]?|добавил[аи]?|добавлен[аоы]?)(?!\p{L})/u.test(
        words,
      )
    )
      return;
    if (!/(?:\{\{data\}\} +(поле|поля|полей)|полей *[—–-]? *\{\{data\}\})/iu.test(raw)) return;
    if (
      /(?:^|\s)(?:не|нет|ни|все|целиком|полностью|снова|ранее|повторно|уже)(?!\p{L})|ошиб|отказ|сбой|удал|скрыт|отправ|достав|неизвест|возможно|кажется/u.test(
        words,
      )
    )
      return;
    if (words.includes('частич') !== (receipt.outcome === 'partial')) return;
    if (
      /(?:пообещал|когда|только что обещал|если|хотел|буду|попробую|собираюсь|потом|завтра|подтверждения нет)/u.test(
        words,
      )
    )
      return;
    return raw.replace('{{data}}', String(receipt.recorded));
  }
  if (parts.length !== 1) return;
  const rest = words.replace(/(?<!\p{L})не (?:записал|сохранил)[аи]?(?!\p{L})/gu, '');
  if (change.test(rest) || /успех|успешно|готово|получилось|в профиле|в базе/u.test(rest)) return;
  switch (receipt.outcome) {
    case 'duplicate':
      return /повтор|дубликат|второй раз/u.test(words) &&
        /не (?:записал|сохранил)|без (?:изменений|записи)/u.test(words)
        ? raw
        : undefined;
    case 'empty':
      return /не (?:удалось |смог |получилось )?(?:разобр|распоз|прочита|нашел|вижу)|нет .{0,26}полей/u.test(
        words,
      )
        ? raw
        : undefined;
    case 'denied':
      return /доступ|разрешени|прав[ао]/u.test(words) &&
        /не |нет|отказ|нельзя|недоступ/u.test(words)
        ? raw
        : undefined;
    case 'unknown':
      return /неизвест|нет подтверждения|подтверждения нет|не подтвержден|не (?:смог |удалось |могу )?подтвер|подтвердить не удалось/u.test(
        words,
      )
        ? raw
        : undefined;
  }
}
