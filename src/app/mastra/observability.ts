import { Observability } from '@mastra/observability';
import type { ObservabilityExporter } from '@mastra/core/observability';
import { isModelRole, isModelTraceId, modelEffort } from '../../contracts/model-profile';
import type { SafeLogger } from '../../logger/types';

export const privateTrace = { hideInput: true, hideOutput: true } as const;

export function localObservability(logger?: Pick<SafeLogger, 'event'>) {
  const local: ObservabilityExporter = {
    name: 'penek',
    async exportTracingEvent({ type, exportedSpan: span }) {
      if (type !== 'span_ended' || span.type !== 'agent_run' || !span.endTime) return;
      const role: unknown = span.metadata?.role;
      if (!isModelRole(role) || !isModelTraceId(span.traceId)) return;
      try {
        logger?.event(
          {
            event: 'model_span',
            traceId: span.traceId,
            role,
            effort: modelEffort[role],
            durationMs: Math.max(0, span.endTime.getTime() - span.startTime.getTime()),
          },
          'debug',
        );
      } catch {
        // Отказ журнала не повторяет запрос или списание.
      }
    },
    async flush() {},
    async shutdown() {},
  };
  return new Observability({
    default: { enabled: false },
    configs: {
      penek: {
        serviceName: 'penek',
        requestContextKeys: [],
        logging: { enabled: false },
        spanFilter: (span) => span.type === 'agent_run',
        exporters: [local],
      },
    },
  });
}
