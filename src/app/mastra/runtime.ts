import type { SafeLogger } from '../../logger/types';

// Приложение само поднимает незавершённые работы из своей очереди SQLite.
export async function openMastra(logger?: Pick<SafeLogger, 'event'>) {
  const [{ Mastra }, { modelAgent }, { localObservability }, { recapWorkflow }, { turnsWorkflow }] =
    await Promise.all([
      import('@mastra/core/mastra'),
      import('./model'),
      import('./observability'),
      import('./recap'),
      import('./turns'),
    ]);
  return new Mastra({
    agents: { penek: modelAgent() },
    workflows: { recap: recapWorkflow(), turns: turnsWorkflow() },
    logger: false,
    observability: localObservability(logger),
    recovery: { workflows: 'off', durableAgents: 'off' },
  });
}
