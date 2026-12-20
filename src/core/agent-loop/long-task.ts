export const lifetimeMs = 24 * 60 * 60_000;
export type LongPlan = {
  title: string;
  stages: string[];
  format?: 'txt' | 'pdf';
  finalOnly?: boolean;
  standalone?: boolean;
};
export type TaskState = 'active' | 'quota' | 'input' | 'ready' | 'unknown' | 'blocked';
export interface TaskSnapshot {
  plan: LongPlan;
  revision: number;
  completed: number;
  state: TaskState;
  question: string | null;
  retry?: number;
  clarification: string | null;
  steps: number;
  attempts: number;
  allowed: number;
  expires: number;
  sources: number[];
  sections: string[];
  previousSection?: string;
}
export function shortLabel(value: unknown, length: number): value is string {
  return (
    typeof value === 'string' &&
    value.trim().length > 0 &&
    value.length <= length &&
    !/[\p{Cc}\u202a-\u202e\u2066-\u2069]/u.test(value)
  );
}
export function validPlan(input: unknown, room: number): input is LongPlan {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return false;
  const { title, stages, format, finalOnly } = input as LongPlan;
  return (
    Object.keys(input).every((k) =>
      ['title', 'stages', 'format', 'standalone', 'finalOnly'].includes(k),
    ) &&
    (!Object.hasOwn(input, 'finalOnly') ||
      (typeof finalOnly === 'boolean' && Object.hasOwn(input, 'format'))) &&
    (!Object.hasOwn(input, 'standalone') || typeof (input as LongPlan).standalone === 'boolean') &&
    shortLabel(title, 100) &&
    Array.isArray(stages) &&
    stages.length >= 2 &&
    stages.length <= Math.min(room, 5) &&
    stages.every((s) => shortLabel(s, 120)) &&
    new Set(stages.map((s) => s.trim())).size === stages.length &&
    (!Object.hasOwn(input, 'format') || format === 'txt' || format === 'pdf')
  );
}
export function nextTaskSection(task: Pick<TaskSnapshot, 'sections' | 'completed'>) {
  const gap = task.sections.indexOf('');
  return gap < 0 ? task.completed : gap;
}
export function planText(task: TaskSnapshot, fixed = false) {
  const { plan, completed, state } = task;
  const waiting = state === 'input' || state === 'quota' || state === 'blocked';
  const title = fixed ? plan.title : plan.title + ' · ' + completed + ' из ' + plan.stages.length;
  const stages = plan.stages.map((stage, index) => {
    const marker = fixed
      ? index + 1 + '.'
      : task.sections[index] || (!task.sections.length && index < completed)
        ? '✅'
        : index === nextTaskSection(task) && !waiting
          ? '🔄'
          : '⬜';
    return marker + ' ' + stage;
  });
  const notice =
    state === 'quota'
      ? 'Пауза до восстановления квоты. Сохраняю работу на 24 часа.'
      : state === 'input'
        ? 'Нужны данные от автора. Ответь на этот план в течение 24 часов. ' + task.question
        : state === 'blocked'
          ? 'Остановился. Не удалось подтвердить завершение этапа.'
          : state === 'ready' && (task.retry ?? 0) >= 2
            ? 'Все этапы выполнены. VK пока не принял файл. Повторю загрузку автоматически.'
            : '';
  return [title, ...stages, notice].filter(Boolean).join('\n');
}
export function assembleTask(task: TaskSnapshot) {
  if (
    task.state !== 'ready' ||
    task.completed !== task.plan.stages.length ||
    task.sections.length !== task.completed ||
    task.sections.some((s) => !s.trim())
  )
    return;
  if (task.plan.finalOnly) return task.sections.at(-1);
  return [
    task.plan.title,
    ...task.sections.map((s, i) => {
      const heading = task.plan.stages[i]!;
      const first = s.split('\n', 1)[0]!.trim();
      return first === heading ? s : [heading, s].join('\n');
    }),
  ].join('\n\n');
}
