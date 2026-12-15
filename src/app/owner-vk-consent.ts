import { deliveryRetry } from '../gateway/delivery';
import { vkReplayWindowMs } from '../channels/vk/outbound';
import { routePrivateInput, type vkPrivateMessages } from '../channels/vk/private-bridge';
import {
  assistantName,
  availableRecipient,
  choice,
  ownerRecipient,
  ownerVersion,
  penekInput,
} from '../channels/vk/owner-recipient';
import type { VkIncoming } from '../channels/vk/normalize';
import { signedParts } from '../channels/vk/outbound-text';
import { waitForVkRead } from '../channels/vk/rate-limit';
import type { CodexBridge, CodexNotification, CodexResponse } from '../contracts/codex-bridge';
import type { PendingTurn, PrivateBridgeStore } from '../storage/vk-private-bridge';
import type { Assistant, OwnerRoute } from '../storage/owner-vk-routing';

const lifetimeMs = 600_000;
const serviceSteps = new Set(['ask', 'offer', 'project', 'none', 'invalid', 'uncertain', 'closed']);
const promptSteps = new Set(['ask', 'offer', 'project']);

function codexParts(title: string, text: string) {
  const label = title
    .replace(/[[\]\p{C}]/gu, ' ')
    .trim()
    .slice(0, 80);
  return signedParts(text, label ? '[Codex · ' + label + '] ' : '[Codex] ');
}

export function ownerVkConsent(options: {
  store: PrivateBridgeStore;
  messages: ReturnType<typeof vkPrivateMessages>;
  openClawReady: () => boolean;
  botReady: () => boolean;
  codex: () => CodexBridge | undefined;
  signal: AbortSignal;
  track: (work: Promise<void>) => void;
}) {
  const { store, messages, signal } = options;
  const { owner, community, peer } = store;
  const active = new Set<string>();
  const retry = deliveryRetry(signal, resume);
  const jobId = (row: OwnerRoute, step = row.step) =>
    [row.epoch, row.cmid, row.revision, step].join('/');
  const tasks = new Map<string, Promise<void>>();
  const projects = () => options.codex()?.projects() ?? [];
  const projectDigest = (epoch: string) => owner.digest(epoch, JSON.stringify(projects()));
  const version = (epoch: string, m: VkIncoming) => owner.digest(epoch, ownerVersion(m));
  function availability(thread: string | null) {
    const client = options.codex();
    return {
      harness: options.openClawReady(),
      bot: options.botReady(),
      codex: !!client?.ready() && (!!thread || projects().length > 0),
    };
  }
  function current(row: OwnerRoute) {
    if (signal.aborted || !owner.current(row.epoch)) return false;
    const actual = owner.get(row.cmid);
    return actual?.step === row.step && actual.revision === row.revision;
  }
  function guard(row: OwnerRoute) {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
    return { signal: bounded, isCurrent: () => !bounded.aborted && current(row) };
  }
  function plan(row: OwnerRoute, target: Assistant, unavailable = false): OwnerRoute {
    const keepReply = target === row.reply_author && row.step !== 'offer';
    const thread = keepReply ? row.thread : null;
    const ready = availability(thread);
    if (unavailable) ready[target] = false;
    const next: OwnerRoute = {
      ...row,
      ...availableRecipient(target, ready),
      thread,
      question: keepReply ? row.question : null,
      reply_author: keepReply ? row.reply_author : null,
    };
    if (
      target === 'harness' &&
      row.reply_author === 'harness' &&
      (row.question === 'question' || row.question === 'status') &&
      next.step === 'offer'
    )
      return { ...next, step: 'closed', candidate: null };
    if (next.step === 'codex' && !thread) {
      const names = projects();
      next.projects = projectDigest(row.epoch);
      next.selection = names.length === 1 ? 0 : row.step === 'project' ? row.selection : null;
      if (next.selection === null) next.step = 'project';
    }
    return next;
  }
  function serviceText(row: OwnerRoute) {
    switch (row.step) {
      case 'ask':
        return 'Кому передать запрос и новые вложения? Ответьте на это сообщение одним именем — OpenClaw, Пенёк или Codex. Для отмены ответьте «Отмена».';
      case 'offer':
        return (
          '[' +
          assistantName[row.candidate!] +
          '] ' +
          assistantName[row.target!] +
          ' сейчас недоступен. Взять задачу? Ответьте на это сообщение «Да» или «Нет».'
        );
      case 'none':
        return 'Сейчас все помощники недоступны. Запрос никому не передан.';
      case 'project':
        return (
          'В каком проекте начать задачу Codex? Ответьте номером проекта или «Отмена».\n' +
          projects()
            .map((name, i) => i + 1 + '. ' + name)
            .join('\n')
        );
      case 'invalid':
        return 'Не удалось проверить исходное сообщение или выбор. Отправьте запрос заново.';
      case 'closed':
        if (row.target === 'harness')
          return 'OpenClaw недоступен. Управление заданием другому помощнику не передано.';
        return 'Этот вопрос или диалог Codex уже закрыт. Ответ в другой диалог не передан.';
      case 'uncertain': {
        if (!row.target)
          return 'Не удалось подтвердить доставку вопроса. Запрос никому не передан. Отправьте его заново.';
        if (
          owner.parts(row.epoch, 'result:' + row.cmid).length ||
          (row.target === 'harness' && store.hasResult(row.cmid, row.epoch))
        )
          return (
            'Ответ ' +
            assistantName[row.target] +
            ' получен. Не удалось подтвердить доставку всех частей. Повторно команду не запускал.'
          );
        const substitute = row.candidate ? '[' + assistantName[row.candidate] + '] ' : '';
        return (
          substitute +
          'Не удалось подтвердить результат ' +
          assistantName[row.target!] +
          '. Повторно команду не запускал.'
        );
      }
      default:
        throw Error('unknown_owner_step');
    }
  }
  async function service(row: OwnerRoute) {
    if (!current(row)) return;
    const prompt = promptSteps.has(row.step);
    if (prompt && row.expires <= Date.now()) {
      owner.save({ ...row, step: 'cancelled' }, row);
      return;
    }
    if (row.step === 'project' && row.projects !== projectDigest(row.epoch)) {
      if (!projects().length) retry.schedule();
      return;
    }
    const source = 'service:' + row.cmid + ':' + row.revision + ':' + row.step;
    const prior = owner.parts(row.epoch, source);
    if (
      prior.length &&
      prior.length === prior[0]?.part_count &&
      prior.every((part) => part.received)
    ) {
      if (!prompt) owner.save({ ...row, step: 'done' }, row);
      return;
    }
    const io = guard(row);
    if (prompt && prior.length) {
      const original = await waitForVkRead(messages.read(row.cmid, io), io.signal);
      if (!io.isCurrent()) return;
      if (!original || version(row.epoch, original) !== row.version || row.expires <= Date.now()) {
        owner.save({ ...row, step: 'cancelled' }, row);
        return;
      }
    }
    const delivered = await messages
      .publishOwner(
        row.epoch,
        source,
        { role: 'service', ...(prompt && { prompt: row.cmid, revision: row.revision }) },
        signedParts(serviceText(row), ''),
        store,
        {
          signal: io.signal,
          isCurrent: () => io.isCurrent() && (!prompt || row.expires > Date.now()),
        },
      )
      .catch(() => false);
    if (!current(row)) return;
    if (delivered) {
      if (!prompt) owner.save({ ...row, step: 'done' }, row);
      return;
    }
    if (prompt && row.expires <= Date.now()) {
      owner.save({ ...row, step: 'cancelled' }, row);
      return;
    }
    const part = owner.parts(row.epoch, source).find((p) => !p.received);
    if (prompt && part?.started_at && Date.now() - part.started_at >= vkReplayWindowMs) {
      // Несверенное предложение закрывается. У предупреждения свой ключ,
      // оно само не может породить цепочку новых предупреждений.
      change(row, { ...row, step: 'uncertain', target: null, candidate: null });
      return;
    }
    retry.schedule();
  }
  function unconfirmed(row: OwnerRoute): OwnerRoute {
    const ready = availability(null);
    return {
      ...row,
      step: 'uncertain',
      candidate: ready.harness ? 'harness' : ready.bot ? 'bot' : ready.codex ? 'codex' : null,
    };
  }
  function change(row: OwnerRoute, next: OwnerRoute) {
    if (current(row) && owner.save(next, row)) launch(next);
  }
  async function submit(row: OwnerRoute) {
    if (!current(row)) return;
    if (row.expires <= Date.now()) return change(row, { ...row, step: 'invalid' });
    const client = options.codex();
    if (!client?.ready()) return change(row, plan(row, 'codex', true));
    const io = guard(row);
    const item = await waitForVkRead(
      messages.input({ ...row, route: 'codex' }, store, io),
      io.signal,
    );
    if (!io.isCurrent()) return;
    if (item.kind !== 'message' || row.expires <= Date.now())
      return change(row, { ...row, step: 'invalid' });
    if (!client.ready()) return change(row, plan(row, 'codex', true));
    const project = row.selection !== null ? projects()[row.selection] : undefined;
    if (!row.thread && (!project || row.projects !== projectDigest(row.epoch)))
      return change(row, { ...row, step: 'invalid' });
    const issued = { ...row, step: 'issued' } as const;
    if (!owner.save(issued, row)) return;
    const deadline = AbortSignal.any([
      signal,
      AbortSignal.timeout(Math.max(1, row.expires - Date.now())),
    ]);
    let response: CodexResponse;
    try {
      response = await waitForVkRead(
        client.submit(
          {
            id: 'vk:' + community + ':' + peer + ':' + row.cmid,
            epoch: row.epoch,
            community,
            peer,
            cmid: row.cmid,
            text: [item.text, ...item.notes].filter(Boolean).join('\n'),
            ...(item.files.length && { files: item.files }),
            ...(row.thread && { thread: row.thread }),
            ...(row.question && { question: row.question }),
            ...(project && { project }),
          },
          deadline,
        ),
        deadline,
      );
    } catch {
      response = { kind: 'unconfirmed' };
    }
    if (!current(issued)) return;
    if (response.kind === 'unavailable') return change(issued, plan(issued, 'codex', true));
    if (response.kind === 'closed') return change(issued, { ...issued, step: 'closed' });
    if (response.kind === 'project' && !row.thread && projects().length)
      return change(issued, {
        ...issued,
        step: 'project',
        projects: projectDigest(row.epoch),
        selection: null,
      });
    if (response.kind !== 'reply' || (row.thread && response.thread !== row.thread))
      return change(issued, unconfirmed(issued));
    const delivered = await messages.publishOwner(
      row.epoch,
      'result:' + row.cmid,
      { role: 'codex', thread: response.thread },
      codexParts(response.title, response.text),
      store,
      guard(issued),
    );
    change(issued, { ...issued, step: delivered ? 'done' : 'uncertain' });
  }
  function launch(row: OwnerRoute) {
    if (row.step !== 'codex' && !serviceSteps.has(row.step)) return;
    const id = jobId(row);
    if (active.has(id)) return;
    active.add(id);
    // Вопрос ввода разблокирует текущий ход. В общей очереди он ждал бы сам себя.
    const lane =
      row.step === 'codex' && row.thread && !row.question ? row.epoch + '/' + row.thread : id;
    const work = (tasks.get(lane) ?? Promise.resolve())
      .then(() => (row.step === 'codex' ? submit(row) : service(row)))
      .catch(() => {
        if (row.step !== 'codex') retry.schedule();
        if (!signal.aborted && row.step === 'codex') {
          const found = owner.get(row.cmid);
          if (found?.step === 'issued') change(found, unconfirmed(found));
          else if (current(row)) change(row, { ...row, step: 'invalid' });
        }
      })
      .finally(() => {
        active.delete(id);
        if (tasks.get(lane) === work) tasks.delete(lane);
      });
    tasks.set(lane, work);
    options.track(work);
  }
  async function answer(event: OwnerRoute, m: VkIncoming, row: OwnerRoute) {
    const selected = choice(m, row);
    if (selected === undefined) {
      owner.save(event);
      return;
    }
    const revision = { ...row, revision: m.cmid, expires: Date.now() + lifetimeMs };
    const control = { ...event, original: row.cmid };
    if (selected === 'cancelled' || row.expires <= Date.now()) {
      owner.save({ ...revision, step: 'cancelled' }, row, control);
      return;
    }
    const io = guard(row);
    const original = await waitForVkRead(messages.read(row.cmid, io), io.signal);
    if (!io.isCurrent()) return;
    let next: OwnerRoute;
    if (!original || version(row.epoch, original) !== row.version || row.expires <= Date.now())
      next = { ...revision, step: 'invalid' };
    else if (typeof selected === 'number') {
      if (row.projects !== projectDigest(row.epoch) || !projects()[selected])
        next = { ...revision, step: 'invalid' };
      else next = plan({ ...revision, selection: selected }, 'codex');
    } else next = plan(revision, selected);
    if (!owner.save(next, row, control)) return;
    if (next.step === 'bot' && original) return penekInput(original, next);
    launch(next);
  }
  async function replayBot(row: OwnerRoute) {
    const io = guard(row);
    const original = await waitForVkRead(messages.read(row.cmid, io), io.signal);
    if (io.isCurrent() && original && version(row.epoch, original) === row.version)
      return penekInput(original, row);
  }
  function route(m: VkIncoming) {
    const base = routePrivateInput(store, options.openClawReady, m);
    if (base !== 'owner') return base;
    const link = store.link();
    if (signal.aborted || !link?.epoch || m.cmid <= link.boundary) return;
    const epoch = link.epoch;
    const prior = owner.get(m.cmid);
    if (prior) {
      if (prior.epoch !== epoch || prior.version !== version(epoch, m)) return;
      if (prior.step === 'bot' && prior.revision === m.cmid) return penekInput(m, prior);
      if (prior.step === 'control' && prior.original) {
        const original = owner.get(prior.original);
        if (original?.epoch === epoch && original.revision === m.cmid && original.step === 'bot')
          return replayBot(original);
      }
      return;
    }
    const event: OwnerRoute = {
      cmid: m.cmid,
      revision: m.cmid,
      expires: Date.now() + lifetimeMs,
      epoch,
      version: version(epoch, m),
      step: 'control',
      target: null,
      candidate: null,
      reply_author: null,
      thread: null,
      question: null,
      projects: null,
      selection: null,
      original: null,
    };
    const author = m.reply?.authorId === -community ? owner.author(epoch, m.reply.cmid) : undefined;
    if (author?.role === 'service' && author.prompt) {
      const row = owner.get(author.prompt);
      if (row?.epoch === epoch && row.revision === author.revision && promptSteps.has(row.step))
        return answer(event, m, row);
      owner.save(event);
      return;
    }
    const target = ownerRecipient(m, author);
    const intent: OwnerRoute = {
      ...event,
      step: 'ask',
      reply_author: author && author.role !== 'service' ? author.role : null,
      thread: author?.thread ?? null,
      question: author?.question ?? null,
    };
    const row = target ? plan(intent, target) : intent;
    if (!owner.save(row)) return;
    if (row.step === 'bot') return penekInput(m, row);
    launch(row);
  }
  function resume() {
    if (signal.aborted) return;
    for (const row of owner.pending()) {
      if (row.step !== 'issued') {
        launch(row);
        continue;
      }
      const id = jobId(row);
      if (active.has(id) || active.has(jobId(row, 'codex'))) continue;
      active.add(id);
      const io = guard(row);
      options.track(
        messages
          .recoverOwnerResult(row.epoch, 'result:' + row.cmid, store, io)
          .catch(() => false)
          .then((confirmed) => change(row, confirmed ? { ...row, step: 'done' } : unconfirmed(row)))
          .finally(() => active.delete(id)),
      );
    }
  }
  return {
    route,
    botUnavailable(cmid: number, issued: boolean) {
      const row = owner.get(cmid);
      if (!row || row.step !== 'bot' || !current(row)) return false;
      change(row, issued ? unconfirmed(row) : plan(row, 'bot', true));
      return true;
    },
    openClawTimeout(turn: PendingTurn) {
      const row = owner.get(turn.cmid);
      if (!row || row.step !== 'harness' || row.epoch !== turn.epoch) return false;
      const next: OwnerRoute = turn.issued
        ? unconfirmed(row)
        : plan({ ...row, expires: Date.now() + lifetimeMs }, 'harness', true);
      if (!owner.save(next, row)) return false;
      launch(next);
      return true;
    },
    resume() {
      retry.clear();
      resume();
    },
    async notify(epoch: string, note: CodexNotification) {
      if (signal.aborted || !owner.current(epoch) || !options.codex()?.ready()) return false;
      const bounded = AbortSignal.any([signal, AbortSignal.timeout(45_000)]);
      const io = {
        signal: bounded,
        isCurrent: () => !bounded.aborted && owner.current(epoch) && !!options.codex()?.ready(),
      };
      return messages.publishOwner(
        epoch,
        'notify:' + note.id,
        { role: 'codex', thread: note.thread, question: note.question ?? null },
        codexParts(note.title, note.text),
        store,
        io,
      );
    },
  };
}
