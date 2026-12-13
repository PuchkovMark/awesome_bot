export const choiceWindow = { seconds: 90, bystanders: 3 };

export function choiceQuestion(text: string) {
  return text.length <= 512 && /^[^?]+\sили\s[^?]+\?\s*$/iu.test(text);
}

export function ordinalChoice(text: string) {
  return /^(?:(?:тогда|давай|выбираю|беру|пожалуй,?)\s+)?(?:перв(?:ый|ую|ое)|втор(?:ой|ую|ое)|[12])(?:\s+вариант)?[.!]?$/iu.test(
    text.trim(),
  );
}

export function withinChoiceWindow(elapsedMs: number, bystanders: number, window = choiceWindow) {
  return elapsedMs >= 0 && elapsedMs <= window.seconds * 1000 && bystanders <= window.bystanders;
}
