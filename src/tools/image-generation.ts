import type { RuntimeTool } from './registry';

export const imageToolName = 'generate_image';

export function imageGenerationTool(
  generate: (description: string) => Promise<string>,
): RuntimeTool {
  return {
    name: imageToolName,
    description:
      'Создать один рисунок по явно выраженной просьбе участника. Передай только описание изображения и нужные предметы, цвета и надписи.',
    access: 'write',
    requiredCapabilities: ['uploadPhoto'],
    parameters: {
      type: 'object',
      additionalProperties: false,
      required: ['description'],
      properties: { description: { type: 'string', minLength: 1, maxLength: 1800 } },
    },
    async execute(args) {
      const description = String(args.description).trim();
      if (!description || Buffer.byteLength(description) > 6000)
        return { text: 'Уточни описание рисунка.', outcome: 'denied' };
      return { text: await generate(description) };
    },
  };
}
