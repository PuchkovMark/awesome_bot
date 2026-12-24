import { RunnableLambda } from '@langchain/core/runnables';
import { entrypoint } from '@langchain/langgraph';
import { createSubAgentMiddleware } from 'deepagents';
import { AIMessage } from 'langchain';
import { nextTaskSection, type TaskSnapshot } from '../core/agent-loop/long-task';
import { deepSeekModel } from '../llm/deepseek-input';

const roles = {
  draft:
    'Подготовь текущий раздел. Если для него не хватает обязательного условия, задай автору один конкретный вопрос через ask_task_author.',
  revise:
    'Примени уточнение автора к текущему разделу. Сохрани совместимые условия и проверь, какие готовые разделы затронуты поправкой. Не спрашивай повторно то, что автор уже сообщил.',
  verify:
    'Сверь итог с запросом автора, готовыми разделами и последними уточнениями. Проверь числа, участников и сроки. Исправь противоречия перед выдачей результата.',
};
type Role = keyof typeof roles;
type Stage = Pick<
  TaskSnapshot,
  'plan' | 'sections' | 'completed' | 'previousSection' | 'clarification' | 'state'
>;

// Одна аренда очереди даёт право на один этап. Граф получает только роль,
// а история, инструменты и ответ остаются в проверяемом сеансе Mastra.
export async function runDeepStage<T extends { kind: string }>(
  stage: Stage,
  signal: AbortSignal,
  current: () => boolean,
  execute: (instruction: string) => Promise<T>,
): Promise<T | undefined> {
  if (signal.aborted || stage.state !== 'active' || !current()) return;
  const index = nextTaskSection(stage);
  if (index >= stage.plan.stages.length) return;
  const final = index + 1 === stage.plan.stages.length;
  const role: Role =
    stage.previousSection || stage.clarification ? 'revise' : final ? 'verify' : 'draft';
  let result: T | undefined;
  let started = false;
  const middleware = createSubAgentMiddleware({
    defaultModel: deepSeekModel,
    defaultTools: [],
    generalPurposeAgent: false,
    subagents: Object.entries(roles).map(([name, description]) => ({
      name,
      description,
      mode: 'isolated',
      runnable: RunnableLambda.from(async () => {
        if (started || name !== role) throw new Error('invalid_stage_dispatch');
        started = true;
        if (current() && !signal.aborted) {
          const check = final && role === 'revise' ? ' ' + roles.verify : '';
          result = await execute(description + check);
        }
        return { messages: [new AIMessage(result?.kind ?? 'interrupted')] };
      }),
    })),
  });
  const dispatch = middleware.tools![0];
  const graph = entrypoint({ name: 'penek-stage' }, async ({ branch }: { branch: Role }) =>
    dispatch.invoke({ subagent_type: branch, description: roles[branch] }, { signal }),
  );
  try {
    const outcome = await graph.invoke({ branch: role }, { signal });
    if (!signal.aborted && current() && result && outcome === result.kind) return result;
  } catch (error) {
    if (!signal.aborted) throw error;
  }
}
