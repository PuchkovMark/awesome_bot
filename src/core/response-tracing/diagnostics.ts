import type { AuthorizationContext, ConnectionScope } from '../../contracts/index';
import type { Storage } from '../../storage/index';
import type { createAuthorizationService } from '../authorization/service';
import { traceBackend } from '../../storage/trace-store';
/** Только доверенная композиция: проверка личности и чтение выполняются в одной транзакции. */
export function createTraceDiagnostics(options: {
  readonly storage: Storage;
  readonly authorization: Pick<
    Awaited<ReturnType<typeof createAuthorizationService>>,
    'readDiagnostics'
  >;
}) {
  const backend = traceBackend(options.storage);
  function visible(context: AuthorizationContext, id?: number) {
    const row = backend.get(context.scope, id);
    if (!row?.payload.diagnostics || context.kind === 'owner') return row;
    const payload = { ...row.payload };
    delete payload.diagnostics;
    return Object.freeze({ ...row, payload: Object.freeze(payload) });
  }
  return Object.freeze({
    routing(context: AuthorizationContext, messageId: number) {
      return options.authorization.readDiagnostics(context, () => {
        if (context.kind !== 'owner') return null;
        const row = backend.routing(context.scope, messageId);
        if (!row) return null;
        const reasons: Readonly<Record<string, string>> = {
          restricted: 'Причина не уточнена',
          silent: 'Включён молчаливый режим',
          reply_other: 'Ответ другому участнику',
          reply_unknown: 'Не удалось проверить адресата ответа',
          mention_flood: 'Превышена частота упоминаний',
          queue_full: 'Очередь заполнена',
          not_addressed: 'Нет обращения к боту',
          forbidden: 'Действие недоступно',
          invalid_input: 'Некорректный вход',
        };
        const explanation = reasons[row.reason];
        return { ...row, ...(explanation && { explanation }) };
      });
    },
    get(context: AuthorizationContext, jobId: number) {
      return options.authorization.readDiagnostics(context, () => visible(context, jobId));
    },
    last(context: AuthorizationContext) {
      return options.authorization.readDiagnostics(context, () => visible(context));
    },
    card(context: AuthorizationContext) {
      const summarize = (trace: import('../../storage/trace-types').TraceRecord | null) => {
        if (!trace) return null;
        const p = trace.payload;
        return {
          at: trace.finishedAt ?? trace.startedAt,
          delivery: p.publication.status,
          reason:
            p.publication.reason !== 'none'
              ? p.publication.reason
              : (p.preparationFailure ?? p.publication.rowId),
          cause: p.route?.kind ?? null,
          media: p.media ?? [],
        };
      };
      return options.authorization.readDiagnostics(context, () => ({
        delivered: summarize(backend.deliveredAnswer(context.scope)),
        latest: summarize(backend.get(context.scope)),
      }));
    },
    explain(context: AuthorizationContext, id?: number) {
      return options.authorization.readDiagnostics(context, () => {
        const trace = backend.deliveredAnswer(context.scope, id);
        if (!trace) return null;
        const cause = trace.payload.route?.kind;
        const reason =
          cause === 'mention'
            ? 'упоминание бота'
            : cause === 'reply'
              ? 'ответ на сообщение бота'
              : cause === 'name'
                ? 'обращение по имени'
                : 'обращение';
        const mode = trace.payload.route?.mode;
        const lines = [`Повод ответа: ${reason}.`];
        if (mode === 'normal' || mode === 'active')
          lines.push(`Режим: ${mode === 'active' ? 'активный' : 'нормальный'}.`);
        const finished = new Date(trace.finishedAt!);
        if (Number.isFinite(finished.getTime()))
          lines.push(`Обработка завершилась ${finished.toISOString()}.`);
        const bytes = trace.payload.context?.layerBytes;
        const sources = [];
        if (bytes?.system) sources.push('системные правила');
        if (bytes?.environment) sources.push('настройки беседы');
        if (bytes?.messages) sources.push('сообщения беседы');
        if (sources.length) lines.push(`Источники: ${sources.join(', ')}.`);
        return { jobId: trace.jobId, text: lines.join('\n') };
      });
    },
  });
}
/** Порт инфраструктурной очистки, не команда участника и не инструмент модели. */
export function createTraceMaintenance(storage: Storage) {
  const backend = traceBackend(storage);
  return Object.freeze({
    prune(scope: ConnectionScope, now: number, limit = 100) {
      return backend.prune(scope, now, limit);
    },
  });
}
