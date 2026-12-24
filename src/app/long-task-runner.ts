import { workControls } from './author-work-control';
import type { WorkOptions } from '../core/agent-loop/author-work-choice';
import { unconfirmedSubmission } from '../core/questionnaire/receipt';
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
import { showCancellation, showPlan } from './long-task-progress';
import { hasServiceBlock } from '../tools/search-output';
import {
  startTask,
  askAuthor,
  askFileAuthor,
  readStage,
  correctStage,
  correctTaskSection,
  chooseTask,
  readTaskSection,
  stageInstruction,
  missingTaskSection,
  progressText,
  type TaskChoice,
} from './long-task-tools';

const resume = { outcome: 'completed', resumeLongTask: true } as const;
const interrupted = { outcome: 'interrupted' } as const;
const reads = new Set([
  'read_document',
  'history_read',
  'chat_activity',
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
  mediaDeferred?: boolean;
  stage?: LongTask;
  expandedHelpers: boolean;
  inputLimit: number;
  maxSteps: number;
  perMinute: number;
  select?: (
    active?: LongPlan,
    published?: boolean,
    controls?: WorkOptions,
  ) => Promise<TaskRoute | undefined>;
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
  const readStatus = () =>
    taskProgress(storage, work.scope, options.author, options.reply, Date.now(), 'published');
  const status = !continued && readStatus();
  const controls =
    !continued && options.select
      ? workControls(storage, work, options.author, options.reply)
      : undefined;
  let remind = false;
  const corrections = new Map<number, string>();
  let edits = 0;
  let onlyReads = true;
  let decision: TaskChoice | undefined;
  const current = () => work.isCurrent() && session.current() && (!continued || !!store.read());
  const progress = async (row: LongTask) => {
    const shown = await showPlan(storage, adapter, work, row, options.perMinute, current);
    return shown && shown !== 'stale' && !('origin' in shown) ? shown : undefined;
  };
  const sourceIds = () => [...new Set([...session.sourceIds(), ...(task?.sources ?? [])])];
  const complete = (
    row: LongTask,
    summary = createAttemptSummary().snapshot(0),
  ): TaskCompletion => {
    const from = Date.now();
    const text = assembleTask(row);
    store.interval('assembly', from, Date.now(), row.completed);
    if (!text) return interrupted;
    const last = row.sections.at(-1)!;
    return {
      outcome: 'completed',
      longTaskFinal: true,
      toolSourceIds: row.sources,
      answerCaption: row.releaseParts
        ? 'В файле выбранные готовые разделы.'
        : row.plan.finalOnly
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
    const shown = await showPlan(storage, adapter, work, created, options.perMinute, current);
    if (!shown || shown === 'stale' || 'origin' in shown) {
      store.settle('failed');
      if (shown === 'stale' || !current() || work.signal.aborted) return interrupted;
      if (shown)
        return {
          ...notice(shown.text),
          authored: { text: shown.text, version: shown.version, technical: true },
        };
      return notice('Не смог показать план. Работа ещё не начата.');
    }
    if (shown.message) controls?.replace();
    if (work.authorCheck) routing.releaseCheck(false);
    return resume;
  }
  const allowFile = () => !options.select || selected?.mode === 'package';
  const tools: LoopTools = {
    ...session,
    sourceIds,
    current: () => session.current() && (!continued || !!store.read()),
    ...(!continued && {
      decorate: (request, index) => {
        // Подбираем историю и справку с учётом уже обязательных инструкций.
        // Иначе дописанный план может вытеснить полученный результат помощника.
        let system = request.system;
        if (controls?.choices.count)
          system +=
            '\nНе объявляй работу приостановленной, изменённой, отменённой, удалённой или возобновлённой. О выполненном управлении сообщает только система по факту. Не обещай остановку или отправку.';
        if (selected?.mode === 'direct')
          system +=
            '\nЕсли нужен один связный текст, напиши его сразу. Объём, перечень тем и заданная последняя строка сами по себе не требуют плана. Длинный ответ система приложит целиком. Без отчёта о подготовке и подсчёте знаков.';
        if (request.tools?.some((tool) => tool.name === startTask.name))
          system +=
            '\nЕсли нужно подготовить и сверить несколько связанных результатов, сначала покажи план через start_long_task, даже когда заказан один итоговый файл. Например, расписание, распределение людей и проверка условий — три этапа. На первом ходу укажи этапы и запрошенный формат, расчёты и написание разделов оставь следующим ходам. При необходимости сначала прочти исходные материалы. Обычный ответ и запись готового текста в файл выполняй напрямую.';
        if (status)
          system +=
            '\nСостояние работы автора в этом разговоре: ' +
            progressText(status) +
            ' Только для вопроса о ходе или выдаче файла. Доставкой занимается очередь. История и отсутствие квитанции не доказывают сбой. Не повторяй работу. На приветствие, проверку связи и новую тему ответь независимо, без упоминания работы.';
        const guided = { ...request, system };
        return session.decorate?.(guided, index) ?? guided;
      },
    }),
    ...(initial && {
      dataVersion: () => String(session.dataVersion?.()) + '/' + edits,
      readyForAnswer: () => false,
      decorate: (request, index) => {
        const prepared = session.decorate?.(request, index) ?? request;
        const remaining = options.inputLimit - estimateRequestInput(prepared);
        const { instruction, data } = stageInstruction(
          task ?? initial,
          remaining,
          work.observer?.previousChecks(initial.branchMask),
        );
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
          task.plan.format ? askFileAuthor : askAuthor,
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
        const from = Date.now();
        try {
          return await session.execute(call, issued);
        } finally {
          store.interval('tool', from);
        }
      }
      if (!issuedHere || !current()) return '{"error":"tool_denied"}';
      if (call.name === correctStage.name && task) {
        const finish = work.toolActivity?.main(correctStage.name);
        const patch = correctTaskSection(task, call.arguments);
        finish?.(patch ? 'success' : 'denied');
        if (!patch) return '{"error":"invalid_correction"}';
        corrections.set(patch.index, patch.changed);
        edits++;
        const sections = [...task.sections];
        sections[patch.index] = patch.changed;
        task = { ...task, sections };
        return '{"corrected":true}';
      }
      if (call.name === readStage.name && task) {
        const finish = work.toolActivity?.main(readStage.name);
        const data = readTaskSection(task, call.arguments);
        finish?.(data ? 'success' : 'denied');
        return data ?? '{"error":"invalid_section"}';
      }
      if (call.name === startTask.name || call.name === askAuthor.name) {
        if (
          decision ||
          !onlyReads ||
          session.completedAction?.() ||
          continued !== (call.name === askAuthor.name)
        )
          return '{"error":"tool_denied"}';
        const finish = work.toolActivity?.main(call.name);
        decision = chooseTask(call, options.maxSteps - 1, !!task?.plan.format);
        finish?.(decision ? 'success' : 'denied');
        if (!decision && task?.plan.format && call.name === askAuthor.name)
          return '{"error":"missing_input_required","instruction":"Доставка автоматическая. Заверши раздел. Только для недостающего документа или условия укажи missing и question."}';
        if (!decision) return '{"error":"invalid_plan"}';
        return { kind: 'task_handled' };
      }
      if (continued && !reads.has(call.name)) return '{"error":"tool_denied"}';
      const from = Date.now();
      try {
        return await session.execute(call, issued);
      } finally {
        store.interval('tool', from);
      }
    },
    longTask: {
      ...(continued && {
        runStage: async (signal, execute) => {
          const stage = task;
          if (!stage || signal.aborted) return;
          const { runDeepStage } = await import('./deep-agents');
          return runDeepStage(
            stage,
            signal,
            () => current() && !routing.held() && store.read()?.revision === stage.revision,
            execute,
          );
        },
        needsSectionText: (text: string) =>
          hasServiceBlock(text) || (!!task && missingTaskSection(task, text)),
      }),
      async prepare() {
        if (!continued) {
          if (!options.select) return;
          let edit = routing.edit();
          const start = Date.now();
          const prior = routing.read();
          selected =
            prior ??
            (await options.select(
              edit?.row.plan ?? controls?.target?.task?.plan,
              !!status,
              controls?.choices,
            ));
          if (!prior) store.interval('mode', start, Date.now(), 0);
          if (!current() || work.signal.aborted) return interrupted;
          // Составление плана и разбор поправки могут завершить ход до основного цикла.
          const choiceSummary = summary();
          work.recordTrace({ summary: choiceSummary });
          // Чтению не нужен допуск к правке. За время выбора мог смениться
          // этап. Смотрим текущее состояние с повторной проверкой видимости.
          if (controls && selected?.mode === 'status' && (controls.target || !status)) {
            const text = controls.answer(selected);
            if (!controls.target) return notice(text);
            const reply = await adapter.personaReplies?.({
              chatId: work.scope.chatId,
              scope: work.scope,
              kind: 'status',
              text,
              key: 'task-status:' + work.jobId,
              signal: work.signal,
              current,
            });
            if (!current() || work.signal.aborted || !controls.current()) return interrupted;
            if (
              reply?.origin === 'model' &&
              reply.chatId === work.scope.chatId &&
              reply.current() &&
              reply.text.includes(text)
            )
              return {
                ...notice(reply.text),
                authored: { text: reply.text, version: reply.version },
              };
            return notice(text);
          }
          // Ответ автора на свою исходную реплику допускается для управления.
          // Обычное уточнение уже читается при проверке актуальности исходного ответа.
          if (
            work.authorCheck &&
            selected?.mode === 'direct' &&
            work.route?.isGroupChat &&
            work.route.kind === 'reply' &&
            options.reply &&
            controls?.target?.request === options.reply
          )
            return { outcome: 'completed' };
          if (
            work.authorReserve &&
            (!controls ||
              !selected ||
              selected.mode === 'direct' ||
              selected.mode === 'plan' ||
              selected.mode === 'package' ||
              (selected.mode === 'control' && selected.action === 'new') ||
              (selected.mode === 'clarify' && !edit))
          ) {
            return { outcome: 'completed', queueFull: true };
          }
          if (controls && !selected && work.authorCheck)
            return notice(controls.answer({ mode: 'control', action: 'uncertain' }));
          const newRequest = selected?.mode === 'control' && selected.action === 'new';
          if (controls && selected?.mode === 'control') {
            if (selected.action !== 'new') {
              const response = controls.answer(selected);
              const source = controls.target;
              if (
                source?.task?.message &&
                !source.task.fixed &&
                source.task.pending === null &&
                current()
              ) {
                if (controls.cancelled())
                  await showCancellation(
                    storage,
                    adapter,
                    work.scope,
                    source.id,
                    source.task,
                    work.signal,
                    current,
                  );
                else if (['pause', 'finish', 'uncertain'].includes(selected.action)) {
                  const live = longTaskStore(storage, work.scope, source.id).read();
                  if (live?.authorPaused && live.shown < live.revision)
                    await showPlan(
                      storage,
                      adapter,
                      { ...work, jobId: source.id },
                      live,
                      options.perMinute,
                      current,
                    );
                }
              }
              return notice(response);
            }
            selected = { mode: 'direct' };
          }
          if (controls && selected?.mode === 'update' && !edit && controls.target?.task) {
            if (!routing.bind(controls.target.id))
              return notice('Ответь на нужный план и уточни поправку.');
            edit = routing.edit();
          }
          if (selected?.mode === 'status') {
            const progress = readStatus();
            if (progress !== 'multiple' || options.reply || edit)
              return notice(progressText(progress, !!options.reply, true));
            // Без ссылки нельзя выбрать одну из работ. Основная модель видит
            // доступные сведения о ходе работы и инструменты статистики.
            selected = { mode: 'direct' };
          }
          if (edit) {
            // Пока модель читала поправку, мог завершиться текущий этап.
            // Принимаем только продвижение того же плана без другой правки.
            const fresh = routing.edit();
            if (
              fresh &&
              fresh.id === edit.id &&
              edit.row.state === 'active' &&
              fresh.row.clarification === edit.row.clarification &&
              JSON.stringify(fresh.row.plan) === JSON.stringify(edit.row.plan)
            )
              edit = fresh;
            const { id, row } = edit;
            const changesPlan =
              !selected || selected.mode === 'update' || selected.mode === 'clarify';
            const showEdit = (plan: LongTask) =>
              showPlan(storage, adapter, { ...work, jobId: id }, plan, options.perMinute, current);
            // В ожидании ответа следующий этап не запустится сам. Если правка
            // вопроса прервалась, сверяем прежнюю операцию без новой отправки.
            // resolve повторно проверит привязку ответа, источники и редакцию.
            if (
              changesPlan &&
              row.author === options.author &&
              row.message &&
              row.operation &&
              row.pending === row.revision
            ) {
              await showEdit(row);
              if (!current() || work.signal.aborted) return interrupted;
            }
            if (!routing.resolve(id, row.revision, selected))
              return notice('Эта работа уже изменилась. Спроси, что уже готово.');
            if (changesPlan) {
              if (selected?.mode === 'update' && selected.hold) controls?.hold();
              const updated = longTaskStore(storage, work.scope, id).read();
              if (updated && !updated.fixed) {
                const shown = await showEdit(updated);
                if (shown === 'stale') return interrupted;
                if (
                  shown &&
                  'shown' in shown &&
                  shown.shown === updated.revision &&
                  updated.question
                )
                  return { outcome: 'completed' };
              }
              if (selected?.mode === 'update')
                return updated?.fixed
                  ? notice('Учту новые условия в этой работе.')
                  : { outcome: 'completed' };
              return notice(updated?.question ?? 'Уточни, что изменить в этой работе.');
            }
          }
          if (!selected)
            return notice('Не смог определить, как выполнить просьбу. Работа ещё не начата.');
          if (selected.mode === 'clarify' && unconfirmedSubmission(selected.question))
            selected = { mode: 'direct' };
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
          const replacement = newRequest || selected.mode === 'package';
          if (replacement) controls?.replace();
          else remind = !!controls?.target?.paused;
          if (
            work.authorCheck &&
            routing.releaseCheck(
              replacement ||
                !!options.mediaDeferred ||
                !controls?.target ||
                !!controls.target.running,
            )
          )
            return interrupted;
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
        if (!decision && !continued) {
          if (remind && result.kind === 'complete' && current()) {
            const extra = controls?.reminder();
            if (extra)
              return {
                outcome: 'completed',
                result: { ...result, text: result.text + '\n\n' + extra },
              };
          }
          return;
        }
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
          // Подстановки фильтра предназначены для диалога. Ни разметка, ни
          // просьба уточнить запрос не могут заменить раздел документа.
          const web = session.webAnswer?.(result.text);
          if (
            !web?.wording &&
            !hasServiceBlock(result.text) &&
            !missingTaskSection(task, result.text)
          ) {
            const body = web ? [web.text, ...web.sources].join('\n') : result.text;
            saved = store.save(revision, body, sources, steps, Date.now(), corrections);
          }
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
