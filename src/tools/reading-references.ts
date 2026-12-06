import { randomBytes } from 'node:crypto';

export function readingReferences<T>() {
  const keys = new Map<T, string>();
  const values = new Map<string, T>();
  return {
    issue(value: T) {
      const existing = keys.get(value);
      if (existing) return existing;
      const key = 'ref_' + randomBytes(9).toString('hex');
      keys.set(value, key);
      values.set(key, value);
      return key;
    },
    resolve(key: string) {
      return values.get(key);
    },
    issued: () => [...values.keys()],
  };
}
