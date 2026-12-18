// Текст никогда не превращаем в вызов. Даже оборванный служебный блок
// целиком заменяем результатом уже выполненной проверки.
const serviceBlock = /<\/?(?:[｜|]\s*DSML(?:[｜|]|\s|$)|dsml:)/iu;

export function searchOutput(text: string, request: string, fallback: () => string | undefined) {
  if (!serviceBlock.test(text)) return text;
  if (serviceBlock.test(request)) {
    // Позволяем объяснить процитированный пример, не публикуя сам блок.
    const explanation = text.replace(/`([^`]+)`/gu, (quoted, sample: string) =>
      serviceBlock.test(sample) && request.includes(sample) ? '[пример вызова]' : quoted,
    );
    if (!serviceBlock.test(explanation)) return explanation;
  }
  return fallback() ?? 'Не удалось выполнить поиск. Попробуй ещё раз.';
}
