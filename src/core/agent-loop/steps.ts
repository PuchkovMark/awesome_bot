import type { RunModelSteps } from '../../llm/types';

// Нейтральные клиенты без планировщика (например, локальные имитаторы).
// У клиентов Mastra последовательность шагов полностью ведёт workflow.
export const localSteps: RunModelSteps = async (step) => {
  for (;;) {
    const result = await step();
    if (result !== undefined) return result;
  }
};
