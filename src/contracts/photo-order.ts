export const maxFoundPhotos = 3;
export const foundPhotoMaxSide = 1600;

const numbers: Record<string, number> = {
  два: 2,
  две: 2,
  три: 3,
  четыре: 4,
  пять: 5,
  шесть: 6,
  семь: 7,
  восемь: 8,
  девять: 9,
  десять: 10,
  одиннадцать: 11,
  двенадцать: 12,
  тринадцать: 13,
  четырнадцать: 14,
  пятнадцать: 15,
  шестнадцать: 16,
  семнадцать: 17,
  восемнадцать: 18,
  девятнадцать: 19,
  двадцать: 20,
  тридцать: 30,
  сорок: 40,
  сто: 100,
};
const photoNoun =
  'фото(?:графи[йияюе]*)?|картин(?:к[аиу]|ок)|изображени[еяй]|сним(?:ок|к[аиу]|ков)|рисун(?:ок|к[аиу]|ков)|иллюстраци[яюйи]';
const count = new RegExp(
  '(?:^|[^\\p{L}\\p{N}])([0-9]+|' +
    Object.keys(numbers).join('|') +
    ')\\s+(?:отдельны[хе]\\s+)?(?:' +
    photoNoun +
    ')(?=$|[^\\p{L}])',
  'giu',
);
const resolution =
  /(?:^|[^\p{L}\p{N}])(?:[48]\s*[кk]|uhd|ultra\s*hd|(?:3840\s*[xх×]\s*2160|2160\s*[xх×]\s*3840))(?=$|[^\p{L}\p{N}])/iu;

export function photoOrderProblem(text: string, maximum: number): string | undefined {
  if (!/фото|сним[ко]|изображен|рисун|картин|иллюстрац|нарисуй|нарисовать/iu.test(text)) return;
  if (resolution.test(text)) return 'Запрошенное разрешение доставки недоступно.';
  for (const match of text.toLowerCase().matchAll(count)) {
    const amount = match[1]!;
    if ((numbers[amount] ?? Number(amount)) > maximum)
      return 'Запрошено больше отдельных изображений, чем можно доставить за одно обращение.';
  }
}
