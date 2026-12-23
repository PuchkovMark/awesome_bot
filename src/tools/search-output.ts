// Текст никогда не превращаем в вызов. Даже оборванный служебный блок
// целиком заменяем результатом уже выполненной проверки.
const serviceBlock = /<\/?(?:[｜|]+\s*DSML(?:[｜|]|\s|$)|dsml:)/iu;

export function hasServiceBlock(text: string) {
  return serviceBlock.test(text);
}

export function searchOutput(text: string, request: string, fallback: () => string | undefined) {
  if (!hasServiceBlock(text)) return text;
  if (hasServiceBlock(request)) {
    // Позволяем объяснить процитированный пример, не публикуя сам блок.
    const explanation = text.replace(/`([^`]+)`/gu, (quoted, sample: string) =>
      serviceBlock.test(sample) && request.includes(sample) ? '[пример вызова]' : quoted,
    );
    if (!hasServiceBlock(explanation)) return explanation;
  }
  return fallback();
}

// Проверяем только разметку результата. Ссылки на непроверенные карточки
// печатаются отдельным блоком, поэтому пустые пункты в тексте не нужны.
export function productReplyText(original: string, rendered: string, hasLinks: boolean) {
  const emptyItem = /^[ \t]*(?:[-–—*•]|\d+[.)])[ \t]*$/u;
  const fields = /\[\[(?:material|link|source):/u;
  const lines = rendered.split('\n');
  const empty = lines.some((line) => emptyItem.test(line));
  if (!hasLinks && (empty || /\[\[(?:material|link):/u.test(original) || fields.test(rendered)))
    return;
  if (!empty && !fields.test(rendered)) return rendered;
  return lines
    .filter((line) => !emptyItem.test(line) && !fields.test(line))
    .join('\n')
    .trim();
}
