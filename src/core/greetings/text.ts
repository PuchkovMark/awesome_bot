export const personalGreetingKey = 'cabinet-welcome-v1';
export interface GreetingTextInput {
  readonly custom?: boolean;
  readonly count: number;
  readonly opening: string;
  readonly name?: string;
  readonly template?: string;
  readonly persona?: string;
  readonly rules?: string;
  readonly facts?: readonly { readonly fieldKey: string; readonly value: string }[];
}

export function formatGreeting(input: GreetingTextInput): string {
  return renderGreeting(input).text;
}
export function renderGreeting(input: GreetingTextInput) {
  const single = input.count === 1;
  const name =
    input.name
      ?.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ')
      .trim()
      .slice(0, 160) ?? '';
  const base = (single && name ? name + '! ' : '') + input.opening;
  const substitutions = {
    приветствие: base,
    имя: single ? name : '',
    персонаж: input.persona ?? '',
    правила: input.rules ?? '',
    профиль: single
      ? (input.facts?.map(({ fieldKey, value }) => fieldKey + ': ' + value).join('\n') ?? '')
      : '',
  };
  const source = input.template?.replace(/\{анкета\}/gu, '');
  const render = source
    ?.replace(
      /\{(приветствие|имя|персонаж|правила|профиль)\}/gu,
      (_, key: keyof typeof substitutions) => substitutions[key],
    )
    .trim();
  const text =
    render && !input.custom && !source?.includes('{приветствие}')
      ? input.opening + '\n' + render
      : render;
  const fallback = !text || text.length > 3500;
  const output = fallback ? base : text;
  return {
    text: output.replace(/([@*])(?=all\b|online\b|все(?!\p{L})|здесь(?!\p{L}))/giu, '$1\u200b'),
    fallback: !!input.template && fallback,
  };
}
