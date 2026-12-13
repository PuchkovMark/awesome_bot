import { randomBytes } from 'node:crypto';

export function readingReferences<T>() {
  const keys = new Map<T, string>();
  const values = new Map<string, T>();
  // Примерка размера выдачи не даёт права читать или адресовать отброшенную строку.
  function preview(value: T) {
    const existing = keys.get(value);
    if (existing) return existing;
    const key = 'ref_' + randomBytes(9).toString('hex');
    keys.set(value, key);
    return key;
  }
  return {
    preview,
    issue(value: T) {
      const key = preview(value);
      values.set(key, value);
      return key;
    },
    resolve(key: string) {
      return values.get(key);
    },
    issued: () => [...values.keys()],
  };
}
