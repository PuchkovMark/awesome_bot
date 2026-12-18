import { memeScenes, sceneOptions } from '../tools/meme-scenes';
import type { EvaluationResult } from './types';

// Подмена выбирает только доступные сцены из нескольких способов обыграть ожидание.
export function memeSceneCheck(): EvaluationResult {
  const history: string[] = [];
  const choices = ['waiting', 'later', 'fossil', 'loading'] as const;
  const rounds = choices.map((scene) => {
    const available = sceneOptions(history, history.length ? 'waiting' : null);
    const ok =
      available.includes(scene) &&
      history.slice(0, 2).every((prev) => !available.some((s) => s === prev)) &&
      (!history.length || (!available.includes('waiting') && available.includes('keep')));
    history.unshift(scene);
    return ok;
  });
  const checks = {
    variety: new Set(memeScenes).size >= 12,
    threeRemakes: rounds.every(Boolean),
    unknown: !sceneOptions([], null).includes('keep'),
    reset: sceneOptions([]).includes('waiting'),
  };
  return {
    scenarioId: 'meme-scene-rotation',
    scenarioRevision: 1,
    model: null,
    prompt: null,
    reason: null,
    outcome: Object.values(checks).every(Boolean) ? 'passed' : 'failed',
    criteria: Object.entries(checks).map(([id, ok]) => ({
      id,
      outcome: ok ? 'passed' : 'failed',
      reason: ok ? 'matched' : 'mismatch',
    })),
  };
}
