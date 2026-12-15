import { binding, stoppedText } from './jobs.mjs';

const formats = ['PPTX', 'PDF', 'PPTX и PDF'];
const longJobMs = 5000;
const identifier = (row) => row.epoch + '/' + row.cmid;
const reply = (text) => ({ text, files: [] });
const plain = (text) =>
  String(text ?? '')
    .trim()
    .replace(/^(?:openclaw|опенклау|опенкло)[\s,:.!?–—-]+/iu, '')
    .replace(/[.!?]+$/u, '')
    .trim()
    .toLowerCase();
const show =
  /^(?:что (?:сейчас )?в работе|(?:какие|мои) задания(?: сейчас)?|статус(?: заданий)?|список заданий)$/u;
const cancel =
  /^(?:отмени|останови|отмена|остановить)(?:\s+(?:задание|работу|подготовку|презентацию|подготовку презентации))?$/u;
const format = /^(?:pptx|pdf|оба|1|2|3)$/u;
const requestFormat = (text) =>
  /(?:подготов|сдела|собер|созда|сгенерир)[а-яё]*\s+.{0,50}презентаци[юи]/iu.test(text) &&
  !/(?:pptx|pdf|пдф)/iu.test(text);
function scopeMatches(item, scope) {
  return (
    binding(item).every((key, i) => key === binding(scope)[i]) &&
    item.cmid === scope.cmid &&
    item.acceptedAt === scope.acceptedAt
  );
}

// Сервер сообщает только актуальные маршруты. Смысл выбора, очередь и ответы
// принадлежат этой SQLite. Пульс соединения не ждёт ни ввод-вывод, ни модель.
export function mobileProcessor(turns, signal) {
  const { jobs, materials } = turns;
  let model, reader, publisher, current, lastPublication;
  const epoch = () => current?.binding?.epoch;
  function active(row) {
    return (
      !signal.aborted &&
      epoch() === row.epoch &&
      current.jobs.some((job) => job.cmid === row.cmid && job.epoch === row.epoch) &&
      jobs.get(row)?.deadline > jobs.now()
    );
  }
  async function control(item, text) {
    if (item.invalidControl || item.untrustedControl)
      return reply('Ответьте на исходное сообщение OpenClaw без пересылок и вложений.');
    if (materials.handles(item, text)) return materials.select(item, text);
    if (show.test(text)) return reply(jobs.status(item));
    if (cancel.test(text)) return reply(await jobs.cancel(item, item.control?.source));
    if (item.control?.purpose === 'question' && format.test(text)) {
      const index = { pptx: 1, pdf: 2, оба: 3 }[text] ?? Number(text);
      const chosen = jobs.choose(item, {
        id: 'text-' + item.cmid,
        messageId: item.control.messageId,
        version: 1,
        index,
      });
      return reply(
        chosen ? 'Принято. Подготовлю ' + formats[index - 1] + '.' : 'Этот выбор уже закрыт.',
      );
    }
    return reply(
      'Ответьте на конкретный вопрос или статус задания. Номер в тексте сам по себе не выбирает задание.',
    );
  }
  async function receive(row, call) {
    const result = await call('/next/' + identifier(row), 'GET');
    const item = result?.item;
    if (!item || !scopeMatches(item, row) || epoch() !== row.epoch) return;
    const text = plain(item.replyText ?? item.text);
    const manage =
      item.kind === 'message' &&
      (materials.handles(item, text) ||
        show.test(text) ||
        cancel.test(text) ||
        format.test(text) ||
        item.control ||
        item.invalidControl ||
        /^(?:да|нет|(?:отмени|останови|статус)\s+.*\d.*)$/u.test(text));
    jobs.register(
      item,
      manage ? 'control' : 'job',
      !manage && item.kind === 'message' && requestFormat(text),
    );
    if (manage) jobs.ready(item, await control(item, text));
  }
  function perform(row) {
    const job = jobs.get(row);
    if (!active(row) || !job?.input) return;
    const item = JSON.parse(job.input);
    if (job.answer) item.text += '\nВладелец выбрал формат: ' + formats[job.answer - 1] + '.';
    item.remainingMs = Math.min(job.deadline - jobs.now(), row.remainingMs);
    const interrupt = new globalThis.AbortController();
    const task = turns
      .process(item, globalThis.AbortSignal.any([signal, interrupt.signal]))
      .then((response) => {
        if (active(row)) jobs.ready(row, response);
      })
      .catch((error) => {
        if (interrupt.signal.aborted || signal.aborted || error?.message === 'still_running')
          return;
        if (active(row))
          jobs.ready(row, reply('Не удалось подтвердить результат. Повторно команду не запускал.'));
      })
      .finally(() => {
        model = undefined;
      });
    model = { row, task, interrupt };
  }
  async function publish(row, call) {
    const job = jobs.get(row);
    if (!active(row) || !job) return;
    const stage = async (value) => {
      const result = await call('/stage/' + identifier(row) + '/' + value, 'POST');
      if (!active(row)) return;
      if (result?.status === 'confirmed') {
        jobs.posted(row, value);
        if (value === 'question') jobs.question(row, Number(result.messageId));
      } else if (result?.status === 'rejected') {
        if (value === 'question')
          jobs.ready(
            row,
            reply('Вопрос о формате не доставлен. Укажите PPTX или PDF в новом запросе.'),
          );
        else jobs.posted(row, 'disabled');
      }
    };
    if (job.state === 'waiting' && !job.question) {
      await stage('question');
      return;
    }
    const running = ['running', 'starting', 'stopping'].includes(job.state);
    if (running && jobs.now() - job.accepted >= longJobMs) {
      const state = job.state === 'stopping' ? 'stopping' : 'running';
      if (job.posted !== state && job.posted !== 'disabled') await stage(state);
      return;
    }
    if (job.state !== 'ready' && job.state !== 'stopped') return;
    const response = job.state === 'stopped' ? reply(stoppedText(job.run)) : JSON.parse(job.reply);
    if (job.kind === 'control' && response.completedBy) {
      const original = jobs.get({ ...row, cmid: response.completedBy });
      if (original?.state !== 'done' || !original.delivery) return;
      // Доступна только сверка существующего ответа, включая повтор после сбоя.
      const result = await call('/reply/' + identifier(row), 'POST', {
        ...response,
        messageId: original.delivery,
      });
      if (result?.delivered === true && result.messageId === original.delivery)
        jobs.delivered(row, original.delivery);
      return;
    }
    if (job.posted === 'running' || job.posted === 'stopping') {
      await stage(
        job.state === 'stopped' ? 'stopped' : response.files.length ? 'files' : 'ready',
      ).catch(() => {});
    }
    if (!active(row)) return;
    const verified = await materials.verify(row, response);
    if (!active(row)) return;
    const result = await call('/reply/' + identifier(row), 'POST', verified);
    if (result?.delivered === true) {
      materials.delivered(row, result.messageId, result.files);
      jobs.delivered(row, result.messageId);
    }
  }
  function tick(packet, call) {
    current = packet;
    if (!packet.binding) {
      model?.interrupt.abort();
      return;
    }
    const identity = packet.binding;
    binding(identity);
    if (!Array.isArray(packet.jobs) || !Array.isArray(packet.events)) throw Error('invalid_scope');
    for (const receipt of packet.delivered ?? []) {
      const row = { ...identity, cmid: receipt.cmid };
      if (!['ready', 'stopped'].includes(jobs.get(row)?.state)) continue;
      materials.delivered(row, receipt.messageId, receipt.files);
      jobs.delivered(row, receipt.messageId);
    }
    for (const event of packet.events) jobs.choose(identity, event);
    const pending = packet.jobs
      .filter((row) => row.epoch === identity.epoch)
      .map((row) => ({ ...identity, ...row }));
    if (model && (!active(model.row) || jobs.get(model.row).state === 'stopped'))
      model.interrupt.abort();
    const missing = pending.find((row) => !jobs.get(row));
    if (missing && !reader)
      reader = receive(missing, call)
        .catch(() => {})
        .finally(() => {
          reader = undefined;
        });
    const items = pending.map((row) => ({ row, job: jobs.get(row) })).filter(({ job }) => !!job);
    for (const { row, job } of items) {
      if (job.kind === 'control' && job.state === 'queued' && !reader) {
        // Никогда не выдаём неоконченное управление модели при восстановлении.
        jobs.ready(row, reply('Не удалось подтвердить действие. Проверьте статус задания.'));
      }
    }
    const next = items.find(
      ({ job }) =>
        (job.kind === 'job' || job.kind === 'service') &&
        ['queued', 'running', 'starting', 'stopping'].includes(job.state),
    );
    if (!model && next) perform(next.row);
    // Неопределённый исход одной публикации не блокирует выдачу других статусов.
    const publishable = items.filter(
      ({ job }) =>
        job.state === 'ready' ||
        job.state === 'stopped' ||
        (job.state === 'waiting' && !job.question) ||
        (job.kind === 'job' &&
          ['starting', 'running', 'stopping'].includes(job.state) &&
          jobs.now() - job.accepted >= longJobMs &&
          job.posted !== 'disabled' &&
          job.posted !== (job.state === 'stopping' ? 'stopping' : 'running')),
    );
    const ready = publishable.find(({ row }) => row.cmid > lastPublication) ?? publishable[0];
    if (!publisher && ready) {
      lastPublication = ready.row.cmid;
      publisher = publish(ready.row, call)
        .catch(() => {})
        .finally(() => {
          publisher = undefined;
        });
    }
  }
  return {
    tick,
    async close() {
      model?.interrupt.abort();
      await Promise.allSettled([model?.task, reader, publisher]);
    },
  };
}
