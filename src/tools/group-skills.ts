import { readFileSync } from 'node:fs';

import type { RuntimeTool } from './registry';

export const sourceSelection = readFileSync(
  new URL('../group-skills/source-selection/SKILL.md', import.meta.url),
  'utf8',
).trim();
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
  readonly weather?: boolean;
}

function allowed(name: Skill, access: Availability) {
  const has = (tool: string) => access.web.includes(tool);
  switch (name) {
    case 'local-plans':
      return !!access.weather || has('web_search');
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
