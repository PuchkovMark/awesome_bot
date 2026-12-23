import type { LlmClient } from '../../src/llm/types';
import { answer } from './application-response-fixture';

// Детерминированные ответы подмены модели для испытаний с занятым основным вызовом.
export const askProgress = '[club314|Пенёк] что уже готово по моей работе?';
export const stopWork = '[club314|Пенёк] отмени мою работу окончательно';
export const continueWork = '[club314|Пенёк] продолжим мою работу';
export function workWords(other?: LlmClient['complete']): LlmClient {
  return {
    complete: async (req) => {
      const { current } = JSON.parse(req.messages[0]!.text!);
      if (current.toLowerCase().endsWith('что уже готово по моей работе?'))
        return { ...answer, text: JSON.stringify({ mode: 'status' }) };
      if (current.endsWith('отмени мою работу окончательно'))
        return { ...answer, text: JSON.stringify({ mode: 'control', action: 'cancel' }) };
      if (current.endsWith('продолжим мою работу'))
        return { ...answer, text: JSON.stringify({ mode: 'control', action: 'resume' }) };
      return other ? other(req) : { ...answer, text: JSON.stringify({ mode: 'direct' }) };
    },
  };
}
