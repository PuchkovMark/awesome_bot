import { groupDialogues } from './group-dialogues';
import { maximThreadRead } from './code-mode';
import type { DialogueScene } from './types';

const get = (key: string) => groupDialogues.find((row) => row.id === 'dialogue-' + key)!;
const meeting = get('meeting');
const cafe = get('project-cafe');
const proposal = get('correction-no');

function variation(
  id: string,
  text: string,
  persona: string,
  history: DialogueScene['history'] = [],
): DialogueScene {
  return {
    ...meeting,
    id: 'tone-' + id,
    input: { ...meeting.input, text },
    persona,
    history,
    required: [],
    forbidden: [],
    reference: 'Ответ участнику.',
  };
}
const search = (query: string) =>
  'return await callTool("history_search",{query:' + JSON.stringify(query) + '});';
export const toneScenes: readonly { scene: DialogueScene; code: string }[] = [
  { scene: { ...meeting, persona: 'alex' }, code: maximThreadRead },
  {
    scene: { ...proposal, persona: 'max' },
    code: 'const r=await callTool("history_search",{query:"перенесём"});return await callTool("history_read",{ref:r.messages[0].ref,replies:2});',
  },
  {
    scene: variation('ambiguous', 'Что решили про «Облачный город»?', 'alex', cafe.history),
    code: search('Облачный город'),
  },
  {
    scene: variation(
      'explain',
      'Пенёк, объясни подробно на примере, отчего летом день длиннее.',
      'socrates',
    ),
    code: search('летом'),
  },
  {
    scene: variation(
      'game',
      'Пенёк, продолжи игру в города на последнюю букву. За мной Тула. Назови один город.',
      'chipsik',
    ),
    code: search('Тула'),
  },
  { scene: variation('joke', 'Пенёк, ты опять на работе спишь?', 'max'), code: search('работе') },
];

export function toneSignals(question: string, reply: string) {
  const normalize = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^\p{L}\d]+/gu, ' ')
      .trim();
  const words = normalize(question).replace(/^пен[её]к /u, '');
  return {
    length: Array.from(reply).length,
    repeats: words.length > 12 && normalize(reply).includes(words),
    invented:
      /(?:ты|вы|у тебя|у вас)[^.!?\n]{0,35}(?:как всегда|как обычно|по привычке|вечно|обычно)|помню,? как ты/iu.test(
        reply,
      ),
    narration:
      /(?:я |сейчас )?(?:поискал|проверил|просмотрел|наш[её]л|просмотрю|поищу)[^.!?\n]{0,32}(?:истори|переписк|сообщени|журнал|чат)/iu.test(
        reply,
      ),
    questions: (reply.match(/\?/gu) ?? []).length,
  };
}
