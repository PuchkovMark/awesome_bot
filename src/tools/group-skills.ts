import { readFileSync } from 'node:fs';
import { unquotedParts } from '../core/author-text';
import type { RuntimeTool } from './registry';

const skills = [
  'web-search',
  'product-search',
  'local-plans',
  'source-check',
  'image-generation',
] as const;
type Skill = (typeof skills)[number];
const instructions = new Map(
  skills.map((name) => [
    name,
    readFileSync(new URL('../group-skills/' + name + '/SKILL.md', import.meta.url), 'utf8'),
  ]),
);
interface Availability {
  readonly web: readonly string[];
  readonly image: boolean;
  /** Только для парного опыта. В рабочем каталоге новые навыки читаются по запросу. */
  readonly experimental?: boolean;
}

const marketplace =
  /(?<![\p{L}\p{N}])(?:wb|вб|ozon|озон(?:а|у|е|ом)?|wildberries|вайлдберри[зс]|маркет(?:а|у|е|ом)?)(?![\p{L}\p{N}])|маркетплейс|товар|market\.yandex/iu;
const product =
  /отзыв|дешевле|недорог|покупк|сколько стоит|сравн\p{L}* цены|карточк\p{L}* (?:модели|предложения)|в\s+наличии|без\s+карт|что пишут (?:про|о) втор|жалуются (?:на|у) втор|подбери.{0,70}(?:до\s*\d|тысяч|руб|₽)/iu;
const local = /погод|прогноз|афиш|куда (?:пойти|сходить)|мероприяти|сеанс|концерт/iu;
const publications =
  /источник|публикац|первоисточник|сверь|википеди|откуда (?:эта|такая) цифра|проверь.{0,20}ссылк/iu;
const web =
  /https?:\/\/|интернет|веб|в сети|сайт|ссылк|расписани|новост|адрес|мест[оа] рядом|(?:найди|покажи|пришли).{0,50}(?:фото|картинк|изображени)|исследовани/iu;
const conversation =
  /(?:что|кто|когда).{0,35}(?:решил|писал|говорил|обсуждал)|в (?:этом |нашем )?(?:чате|журнале)|переписк|истори[ию] (?:чата|сообщений)/iu;
const requestedWeb =
  /(?:проверь|найди|поищи|посмотри|сравни|сверь).{0,60}(?:в интернете|в сети|на сайте)/iu;
function focusOfPart(text: string): Exclude<Skill, 'image-generation'> | undefined {
  if (conversation.test(text) && !requestedWeb.test(text)) return;
  if (marketplace.test(text)) return 'product-search';
  if (local.test(text)) return 'local-plans';
  if (product.test(text)) return 'product-search';
  if (publications.test(text)) return 'source-check';
  if (web.test(text)) return 'web-search';
}

export function webFocus(text: string) {
  return unquotedParts(text).map(focusOfPart).find(Boolean);
}

export function localConversation(text: string) {
  const direct = unquotedParts(text)
    .join(' ')
    .replace(/^\s*(?:\[club\d+\|[^\]]+\])?\s*(?:пенек|вопрос)?[,:!\s]*/u, '')
    .trim();
  if (requestedWeb.test(direct) || /https?:\/\//iu.test(direct)) return false;
  return (
    /^(?:привет(?:ик)?|добрый (?:день|вечер)|здравствуй(?:те)?|как дела|спасибо|привет[, ]+как дела|сколько (?:сейчас )?времени|который час)[.?!\s]*$/iu.test(
      direct,
    ) ||
    /^(?:о чем (?:мы )?(?:говорили|договаривались|писали)|(?:что|когда) (?:мы )?(?:обсуждали|решили)|кто (?:из нас )?(?:писал|говорил|упоминал))(?:\s|[?!,.]|$)/iu.test(
      direct,
    ) ||
    /(?:что|кто|когда).{0,28}(?:мы (?:уже )?решили|(?:здесь|в (?:этом |нашем )?(?:чате|журнале)) (?:на)?писа|обсуждали в (?:этом |нашем )?чате)|(?:найди|вспомни|поищи).{0,20}в (?:нашей |этой )?(?:переписке|истории чата|журнале)/iu.test(
      direct,
    )
  );
}
export function webGuidanceNeeded(text: string) {
  return webFocus(text) !== undefined;
}

function allowed(name: Skill, access: Availability) {
  const has = (tool: string) => access.web.includes(tool);
  switch (name) {
    case 'image-generation':
      return access.image;
    case 'product-search':
      return ['product_search', 'product_compare', 'product_details', 'product_reviews'].every(has);
    case 'source-check':
      return has('open_web_page') && has('web_search');
    default:
      return has('web_search');
  }
}

export function selectGroupSkill(
  access: Availability,
  text: string,
  directImage: boolean,
): Skill | undefined {
  if (directImage) return access.image ? 'image-generation' : undefined;
  const focus = webFocus(text);
  if (!focus) return;
  if (access.experimental && allowed(focus, access)) return focus;
  return allowed('web-search', access) ? 'web-search' : undefined;
}

export function groupSkillInstruction(name: Skill, access: Availability) {
  if (!allowed(name, access)) return '';
  const instruction = instructions.get(name)!;
  if (name !== 'web-search') return instruction;
  return (
    instruction +
    (
      [
        ['serper_search', 'news, places, photos'],
        ['tavily_search', 'comparisons'],
        ['open_web_page', 'public links'],
        ['web_search', 'other facts'],
      ] as const
    )
      .filter(([tool]) => access.web.includes(tool))
      .map(([tool, use]) => tool + ' for ' + use + '.')
      .join(' ')
  );
}

export function groupSkillTool(access: Availability): RuntimeTool | undefined {
  const names = skills.filter((name) => allowed(name, access));
  if (!names.length) return;
  return {
    name: 'read_skill',
    access: 'read',
    description: 'Прочитай один из доступных навыков — ' + names.join(', '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: { name: { type: 'string', enum: names } },
    },
    async execute(args) {
      const name = names.find((item) => item === args.name);
      if (!name) return { text: '{"error":"tool_denied"}', outcome: 'denied' };
      return { text: JSON.stringify({ name, instruction: groupSkillInstruction(name, access) }) };
    },
  };
}
