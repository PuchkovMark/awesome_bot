import { unquotedParts } from '../core/author-text';
import { publicModel } from './photo-product-query';

// Здесь уже выбран товарный поиск. Проверяем форму единого обозначения,
// не извлекаем команды и не собираем модель из разных частей переписки.
const designation =
  /(?<![\p{L}\p{N}@./_-])(?:([a-z]{2,16}) +)?([a-z]{2,16} (?:note |pro )?[a-z]?\d{1,3}[a-z]?(?: (?:[a-z]{1,5}|5g)){0,2}) +(2|3|4|6|8|12|16|18|24|32) *(?:gb|гб)? *\/ *(16|32|64|128|256|512|1024)(?: *(?:gb|гб))?(?![\p{L}\p{N}/_-]| *(?:tb|тб))/gu;

function* variants(text: string) {
  for (const match of text.matchAll(designation)) {
    const [, brand, model, ram, storage] = match;
    if (!publicModel(model!)) continue;
    const prefix = brand && publicModel(model!, brand) ? brand : undefined;
    const start = prefix ? match.index : match.index + match[0].indexOf(model!);
    const end = match.index + match[0].length;
    yield { start, end, brand: prefix, key: model + ' ' + ram + '/' + storage };
  }
}

export function productDesignations(author: string) {
  const supplied = unquotedParts(author)
    .flatMap((part) => part.split(/https?:\/\/\S+|\[[^\]]*\]|„[^“]*“|‘[^’]*’|'[^']*'/giu))
    .flatMap((part) => [...variants(part)]);
  if (!supplied.length) return;
  return (query: string) => {
    const text = query.toLowerCase();
    for (const variant of variants(text)) {
      const { brand, key, start, end } = variant;
      const before = text.slice(0, start);
      const after = text.slice(end);
      // Не даём добавлять номера или ещё одно обозначение рядом с разрешённым.
      if (/\p{N}/u.test(before + after)) return;
      if (supplied.some((source) => source.key === key && (!brand || source.brand === brand)))
        return { before, value: text.slice(start, end) };
    }
  };
}
