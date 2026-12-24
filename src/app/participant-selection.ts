import type { UserId } from '../contracts/index';

interface ParticipantName {
  readonly user: UserId;
  readonly name: string | null;
  readonly address?: string | undefined;
}
function normalized(text: string) {
  return text.normalize('NFC').toLocaleLowerCase('ru').replaceAll('ё', 'е').trim().split(/\s+/u);
}
function matches(word: string, name: string) {
  if (word === name) return true;
  if (name.length < 2) return false;
  if (/[бвгджзклмнпрстфхцчшщ]$/u.test(name)) return word === name + 'а' || word === name + 'у';
  const stem = name.slice(0, -1);
  if (name.endsWith('а')) return word === stem + 'ы' || word === stem + 'и' || word === stem + 'е';
  if (name.endsWith('я')) return word === stem + 'и' || word === stem + 'е';
  if (name.endsWith('й') || name.endsWith('ь')) {
    if (word === stem + 'я' || word === stem + 'ю' || word === stem + 'и') return true;
    if (/(?:ый|ой|ий)$/u.test(name))
      return word === name.slice(0, -2) + 'ого' || word === name.slice(0, -2) + 'его';
  }
  return false;
}
export function selectParticipant(
  rows: readonly ParticipantName[],
  complete: boolean,
  requested?: string,
  explicit?: UserId,
) {
  const words = requested ? normalized(requested) : [];
  if (!words.length)
    return explicit && rows.some((row) => row.user === explicit) ? explicit : undefined;
  if (!complete && !explicit) return;
  const matchesName = (label: string) => {
    const parts = normalized(label);
    return words.every((word, i) => matches(word, parts[i] ?? ''));
  };
  const found = rows.filter(
    (row) => (row.name && matchesName(row.name)) || (row.address && matchesName(row.address)),
  );
  if (explicit) return found.some((row) => row.user === explicit) ? explicit : undefined;
  return found.length === 1 ? found[0]!.user : undefined;
}
