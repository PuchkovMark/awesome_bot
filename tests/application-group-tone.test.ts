import { expect, test } from 'vitest';
import { groupTonePrompt } from '../src/core/context/format';
import { toneScenes } from '../src/evals/group-tone';
import { groupDialogues } from '../src/evals/group-dialogues';
import { runDialogue } from '../src/evals/runner';
import { answer } from './helpers/application-response-fixture';

test.each(toneScenes)(
  'манера и факты $scene.id до и после finish',
  async ({ scene, code }) => {
    let step = 0;
    const inputs: string[] = [];
    const response = await runDialogue(scene, {
      maxCalls: 2,
      client: {
        async complete(request) {
          const data = JSON.parse(request.messages[0]!.text!);
          inputs.push(request.system);
          expect(data.persona?.name).toBeDefined();
          expect(request.system).not.toContain(data.persona.style);
          if (step++ === 0)
            return {
              kind: 'tool_calls',
              text: null,
              usage: answer.usage,
              calls: [
                { name: 'run_code', id: 'read', arguments: JSON.stringify({ code, finish: true }) },
              ],
            };
          expect(data.evidence).toBeDefined();
          if (scene.id === 'dialogue-meeting')
            expect(JSON.stringify(data.evidence)).toContain('семь вечера');
          return { ...answer, text: scene.reference };
        },
      },
    });
    expect(step).toBe(2);
    for (const system of inputs) expect(system.split(groupTonePrompt)).toHaveLength(2);
    expect(response.dialogue).toMatchObject({ recipient: 'current', recorded: true });
  },
  15000,
);

test('обсуждение Пенька между участниками без обращения не порождает ответа', async () => {
  const base = groupDialogues.find((s) => s.id === 'dialogue-silence')!;
  const result = await runDialogue({
    ...base,
    input: { ...base.input, text: 'Ира, как тебе вчерашний ответ Пенька?' },
  });
  expect(result.dialogue).toMatchObject({ calls: [], recorded: false });
});
