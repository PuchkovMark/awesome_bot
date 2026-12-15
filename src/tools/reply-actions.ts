import type { CapabilitySnapshot } from '../contracts/index';

export function availableChoices(snapshot: CapabilitySnapshot, kind: 'reaction' | 'sticker') {
  if (snapshot.support[kind] !== 'supported') return [];
  const choices = (kind === 'reaction' ? snapshot.reactionChoices : snapshot.stickerChoices) ?? [];
  return choices.filter(
    ({ id, label }) =>
      Number.isSafeInteger(id) &&
      id > 0 &&
      typeof label === 'string' &&
      label.trim() !== '' &&
      label.length <= 50 &&
      !/[\p{Cc}\p{Cf}]/u.test(label) &&
      choices.filter((other) => other.label === label || other.id === id).length === 1,
  );
}
