import type { TaskRoute } from '../core/agent-loop/task-choice';
import type { LongPlan } from '../core/agent-loop/long-task';
import { taskRouting } from '../storage/task-routing';
import { taskCaption } from './answer-document';
import type { Storage } from '../storage/types';
import type { ChannelAdapter } from '../contracts/adapter';
import type { LoopTools, TaskCompletion } from '../core/agent-loop/types';
import type { QueueHandlerInput } from '../core/chat-queue/types';
import { createAttemptSummary } from '../core/agent-loop/summary';
import { estimateRequestInput } from '../core/context/budget';
import { assembleTask } from '../core/agent-loop/long-task';
import { longTaskStore, taskProgress, type LongTask } from '../storage/long-task-store';
import type { PlatformMessageId, UserId } from '../contracts';
import { showPlan } from './long-task-progress';
import {
  startTask,
  askAuthor,
  readStage,
  correctStage,
  correctTaskSection,
  chooseTask,
  readTaskSection,
  stageInstruction,
  progressText,
  type TaskChoice,
} from './long-task-tools';

const resume = { outcome: 'completed', resumeLongTask: true } as const;
const interrupted = { outcome: 'interrupted' } as const;
const reads = new Set([
  'read_document',
  'history_read',
  'history_search',
  'history_thread',
  'find_tools',
  'run_code',
  'get_weather',
  'search_facts',
  'select_web_evidence',
  'delegate',
  'read_delegation',
  'read_material',
]);
export function taskPolicy(input: {
  initiative: boolean;
  recap: boolean;
  voice: boolean;
  continued: boolean;
  inputLimit: number | undefined;
  selector: boolean;
}) {
  const text = !input.initiative && !input.recap && !input.voice;
  const eligible = text && !!input.inputLimit && (input.continued || input.inputLimit >= 24_576);
  return {
    eligible,
    select: eligible && !input.continued && input.selector,
    create: text && !input.continued,
  };
}

export function taskSession(options: {
  storage: Storage;
  adapter: ChannelAdapter;
  work: QueueHandlerInput;
  author: UserId;
  reply?: PlatformMessageId;
  session: LoopTools;
  initialSources: readonly number[];
  stage?: LongTask;
  expandedHelpers: boolean;
  inputLimit: number;
  maxSteps: number;
  perMinute: number;
  select?: (active?: LongPlan) => Promise<TaskRoute | undefined>;
  accept?: (route: TaskRoute) => boolean;
  canCreate?: (format: unknown, content: unknown) => boolean;
}): LoopTools {
  const { work, storage, adapter, session } = options;
  const store = longTaskStore(storage, work.scope, work.jobId);
  const routing = taskRouting(storage, work.scope, work.jobId);
  let selected: TaskRoute | undefined;
  const continued = work.longTurn !== undefined;
  let task = options.stage;
  const initial = task;
  const status =
    !continued &&
    taskProgress(storage, work.scope, options.author, options.reply, Date.now(), 'published');
  const corrections = new Map<number, string>();
  let edits = 0;
  let onlyReads = true;
  let decision: TaskChoice | undefined;
  const current = () => work.isCurrent() && session.current() && (!continued || !!store.read());
  const progress = (row: LongTask) =>
    showPlan(storage, adapter, work, row, options.perMinute, current);
  const sourceIds = () => [...new Set([...session.sourceIds(), ...(task?.sources ?? [])])];
  const complete = (
    row: LongTask,
    summary = createAttemptSummary().snapshot(0),
  ): TaskCompletion => {
    const text = assembleTask(row);
    if (!text) return interrupted;
    const last = row.sections.at(-1)!;
    return {
      outcome: 'completed',
      longTaskFinal: true,
      toolSourceIds: row.sources,
      answerCaption: row.plan.finalOnly
        ? 'В файле — итоговый отчёт «' + row.plan.title + '».'
        : taskCaption(row.plan.title, last),
      ...(row.plan.format && { answerFormat: row.plan.format }),
      result: { kind: 'complete', text, summary },
      toolResultsCurrent: () => store.read()?.revision === row.revision,
    };
  };
  const summary = () => createAttemptSummary().snapshot(0, session.helperSummary?.() ?? []);
  const notice = (text: string): TaskCompletion => ({
    outcome: 'completed',
    result: { kind: 'complete', text, summary: summary() },
  });
  async function begin(
    plan: LongPlan,
    sources: readonly number[],
    steps: number,
    attempts: number,
  ): Promise<TaskCompletion> {
    const created = store.create(
      plan,
      sources,
      steps,
      attempts,
      options.maxSteps,
      Date.now(),
      options.expandedHelpers,
      !!options.select,
    );
    if (!created) return interrupted;
    const shown = await progress(created);
    if (!shown) {
      store.settle('failed');
      return notice('Не смог показать план. Работа ещё не начата.');
    }
    return resume;
  }
  const allowFile = () => !options.select || selected?.mode === 'package';
  const tools: LoopTools = {
    ...session,
    sourceIds,
    current: () => session.current() && (!continued || !!store.read()),
    ...(!continued && {
      decorate: (request, index) => {
        const prepared = session.decorate?.(request, index) ?? request;
        let system = prepared.system;
        if (prepared.tools?.some((tool) => tool.name === startTask.name))
          system +=
            '\nЕсли нужно подготовить и сверить несколько связанных результатов, сначала покажи план через start_long_task, даже когда заказан один итоговый файл. Например, расписание, распределение людей и проверка условий — три этапа. На первом ходу укажи этапы и запрошенный формат, расчёты и написание разделов оставь следующим ходам. При необходимости сначала прочти исходные материалы. Обычный ответ и запись готового текста в файл выполняй напрямую.';
        if (status)
          system +=
            '\nСостояние работы автора в этом разговоре: ' +
            progressText(status) +
            ' Если спрашивают о ходе работы или просят выдать уже готовый результат, объясни состояние по этим данным. Доставкой занимается очередь. Не заказывай работу повторно, не проси повторить отправку и не утверждай, что файл доставлен. Новую просьбу выполни независимо.';
        return { ...prepared, system };
      },
    }),
    ...(initial && {
      dataVersion: () => String(session.dataVersion?.()) + '/' + edits,
      readyForAnswer: () => false,
      decorate: (request, index) => {
        const prepared = session.decorate?.(request, index) ?? request;
        const remaining = options.inputLimit - estimateRequestInput(prepared);
        const { instruction, data } = stageInstruction(task ?? initial, remaining);
        const messages = prepared.messages.slice(),
          latest = messages[index];
        if (latest?.role !== 'user') throw new Error('long_task_missing_request');
        messages[index] = {
          ...latest,
          text: JSON.stringify({ ...JSON.parse(latest.text), taskData: data }),
        };
        return { ...prepared, messages, system: prepared.system + instruction };
      },
    }),
    async schemas(request) {
      const base = (await session.schemas(request)).filter(
        (t) => t.name !== 'create_file' || allowFile(),
      );
      if (continued) {
        if (!task) return [];
        return [
          ...base.filter((s) => reads.has(s.name)),
          ...(task.completed || task.previousSection ? [readStage] : []),
          ...(task.completed ? [correctStage] : []),
          ...(task.fixed ? [] : [askAuthor]),
        ];
      }
      if (decision || !onlyReads || session.completedAction?.()) return base;
      const choices = [startTask, ...base];
      return estimateRequestInput({ ...request, tools: choices }) + 3000 <= options.inputLimit
        ? choices
        : base;
    },
    async execute(call, issued) {
      const issuedHere = issued.some((t) => t.name === call.name);
      if (call.name === 'create_file' && options.canCreate) {
        try {
          const { format, content } = JSON.parse(call.arguments);
          if (!issuedHere || !allowFile()) return '{"error":"plan_required"}';
          if (!options.canCreate(format, content))
            return '{"error":"source_mismatch","instruction":"Текст не совпадает со всем выбранным фрагментом. Файл не создан. Уточни границы у автора."}';
        } catch {
          return '{"error":"tool_denied"}';
        }
      }
      if (
        !continued &&
        call.name !== startTask.name &&
        call.name !== askAuthor.name &&
        call.name !== readStage.name
      ) {
        if (issuedHere && !reads.has(call.name)) onlyReads = false;
        return session.execute(call, issued);
      }
      if (!issuedHere || !current()) return '{"error":"tool_denied"}';
      if (call.name === correctStage.name && task) {
        const patch = correctTaskSection(task, call.arguments);
        if (!patch) return '{"error":"invalid_correction"}';
        corrections.set(patch.index, patch.changed);
        edits++;
        const sections = [...task.sections];
        sections[patch.index] = patch.changed;
        task = { ...task, sections };
        return '{"corrected":true}';
      }
      if (call.name === readStage.name && task)
        return readTaskSection(task, call.arguments) ?? '{"error":"invalid_section"}';
      if (call.name === startTask.name || call.name === askAuthor.name) {
        if (
          decision ||
          !onlyReads ||
          session.completedAction?.() ||
          continued !== (call.name === askAuthor.name)
        )
          return '{"error":"tool_denied"}';
        decision = chooseTask(call, options.maxSteps - 1);
        if (!decision) return '{"error":"invalid_plan"}';
        return { kind: 'task_handled' };
      }
      if (continued && !reads.has(call.name)) return '{"error":"tool_denied"}';
      return session.execute(call, issued);
    },
    longTask: {
      async prepare() {
        if (!continued) {
          if (!options.select) return;
          const edit = routing.edit();
          const start = Date.now();
          selected = routing.read() ?? (await options.select(edit?.row.plan));
          if (!current() || work.signal.aborted) return interrupted;
          // Составление плана и разбор поправки могут завершить ход до основного цикла.
          const choiceSummary = summary();
          work.recordTrace({ summary: choiceSummary });
          if (edit) {
            if (!routing.resolve(edit.id, edit.row.revision, selected))
              return notice('Эта работа уже изменилась. Проверь её состояние через /план.');
            if (selected?.mode === 'status') return notice(progressText(status || undefined, true));
            if (selected?.mode === 'update' || !selected || selected.mode === 'clarify') {
              const updated = longTaskStore(storage, work.scope, edit.id).read();
              if (updated && !updated.fixed)
                await showPlan(
                  storage,
                  adapter,
                  { ...work, jobId: edit.id },
                  updated,
                  options.perMinute,
                  current,
                );
              if (selected?.mode === 'update')
                return updated?.fixed
                  ? notice('Учту новые условия в этой работе.')
                  : { outcome: 'completed' };
              return notice(updated?.question ?? 'Уточни, что изменить в этой работе.');
            }
          }
          if (!selected)
            return notice('Не смог определить, как выполнить просьбу. Работа ещё не начата.');
          if (selected.mode === 'clarify') return notice(selected.question);
          if (selected.mode === 'plan')
            return begin(
              selected.plan,
              options.initialSources,
              choiceSummary.steps,
              choiceSummary.attempts,
            );
          if (selected.mode !== 'direct' && selected.mode !== 'package') return interrupted;
          if (!routing.read() && !routing.remember(selected, start)) return interrupted;
          if (options.accept && !options.accept(selected))
            return notice('Уточни, какой текст сохранить. Ответь на исходное сообщение с текстом.');
          return;
        }
        if (!task || !current()) return interrupted;
        if (!task.message || task.pending || (task.shown < task.revision && !task.fixed)) {
          task = await progress(task);
          if (!task) return interrupted;
          if (!task.message) return resume;
        }
        if (routing.held()) return resume;
        if (task.state === 'ready') return complete(task);
        if (task.state !== 'active') return resume;
      },
      async finish(result, additional) {
        if (!decision && !continued) return;
        if (!current() || work.signal.aborted) return interrupted;
        const sources = [...new Set([...options.initialSources, ...sourceIds(), ...additional])];
        const { steps, attempts } = result.summary;
        if (!continued) {
          if (!decision || !('plan' in decision) || result.kind !== 'complete') return interrupted;
          return begin(decision.plan, sources, steps, attempts);
        }
        if (!task) return interrupted;
        const revision = task.revision;
        let saved: LongTask | undefined;
        if (result.kind === 'quota_exhausted' || result.kind === 'token_budget_exhausted') {
          saved = store.pause(revision, 'quota', undefined, Date.now(), steps);
        } else if (decision && 'question' in decision && result.kind === 'complete') {
          saved = store.pause(revision, 'input', decision.question, Date.now(), steps);
        } else if (
          result.kind === 'complete' &&
          (!result.summary.responseRecovery ||
            result.summary.responseRecovery.outcome === 'recovered')
        ) {
          const web = session.webAnswer?.(result.text);
          const body = web ? [web.text, ...web.sources].join('\n') : result.text;
          saved = store.save(revision, body, sources, steps, Date.now(), corrections);
        }
        saved ??= store.pause(revision, 'blocked', undefined, Date.now(), steps);
        if (!saved) return interrupted;
        if (routing.held()) return resume;
        task = await progress(saved);
        if (!task) return interrupted;
        return task.state === 'ready' && !routing.held() ? complete(task, result.summary) : resume;
      },
    },
  };
  return tools;
}
