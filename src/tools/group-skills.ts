import { readFileSync } from 'node:fs';
import type { RuntimeTool } from './registry';

const instructions = {
  'web-search': readFileSync(
    new URL('../group-skills/web-search/SKILL.md', import.meta.url),
    'utf8',
  ),
  'image-generation': readFileSync(
    new URL('../group-skills/image-generation/SKILL.md', import.meta.url),
    'utf8',
  ),
};

export function groupSkillInstruction(name: keyof typeof instructions) {
  return instructions[name];
}

export function groupSkillTool(web: boolean, image: boolean): RuntimeTool | undefined {
  const names = [...(web ? ['web-search'] : []), ...(image ? ['image-generation'] : [])];
  if (!names.length) return;
  return {
    name: 'read_skill',
    access: 'read',
    description:
      'Прочитать инструкцию зарегистрированного навыка перед первым действием. Доступны ' +
      names.join(', '),
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['name'],
      properties: { name: { type: 'string', enum: names } },
    },
    async execute(args) {
      return {
        text: JSON.stringify({
          name: args.name,
          instruction: instructions[args.name as keyof typeof instructions],
        }),
      };
    },
  };
}
