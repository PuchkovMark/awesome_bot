export { withRecentHistory, withoutLinks } from '../core/context/history-window';
// Скрипт может вернуть одну строку без её родителя. Его ref тогда нельзя
// переносить в следующий запрос даже косвенно, через поле replyTo.
export function keepReturnedLinks(text: string) {
  if (!text.includes('"replyTo"')) return text;
  const refs = new Set<string>();
  const result = JSON.parse(text, (key, value: unknown) => {
    if (key === 'ref' && typeof value === 'string') refs.add(value);
    return value;
  });
  return JSON.stringify(result, (key, value: unknown) =>
    key === 'replyTo' &&
    typeof value === 'string' &&
    /^ref_[0-9a-f]{18}$/.test(value) &&
    !refs.has(value)
      ? undefined
      : value,
  );
}
