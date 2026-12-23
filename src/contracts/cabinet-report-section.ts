import type { CabinetModelTotals, CabinetReport } from './cabinet-reports';

export type ReportSection = 'activity' | 'tokens';

function activityModel({ steps, attempts, errors, tools }: CabinetModelTotals) {
  return { steps, attempts, errors, tools };
}

/** Поля одного видимого раздела. Новые поля отчёта владельца сюда автоматически не попадают. */
export function cabinetReportSection(data: CabinetReport, section: ReportSection) {
  const { period, granularity, from, through, startedAt, total } = data;
  const calendar = { period, granularity, from, through, startedAt };
  if (section === 'tokens') {
    return {
      section,
      report: {
        ...calendar,
        split: data.split,
        ...(data.purposes && { purposes: data.purposes }),
        points: data.points.map(({ at, tokens, incomplete }) => ({ at, tokens, incomplete })),
        total: total && {
          tokens: total.tokens,
          main: { tokens: total.main.tokens },
          subagents: { tokens: total.subagents.tokens },
          background: total.background,
          initiative: total.initiative,
          initiativeDelivered: total.initiativeDelivered,
        },
      },
    } as const;
  }
  return {
    section,
    report: {
      ...calendar,
      requestsStartedAt: data.requestsStartedAt,
      operationsStartedAt: data.operationsStartedAt,
      operations: data.operations,
      points: data.points.map(
        ({ at, requests, images, web, waiting, processing, errors, quota, partial, unknown }) => ({
          at,
          requests,
          images,
          web,
          waiting,
          processing,
          errors,
          quota,
          partial,
          unknown,
        }),
      ),
      total: total && {
        requests: total.requests,
        images: total.images,
        web: total.web,
        quota: total.quota,
        queueFull: total.queueFull,
        flood: total.flood,
        expired: total.expired,
        interrupted: total.interrupted,
        ...(total.waitingCount !== undefined && {
          waitingCount: total.waitingCount,
          processingCount: total.processingCount,
        }),
        waitingMs: total.waitingMs,
        processingMs: total.processingMs,
        delivered: total.delivered,
        partial: total.partial,
        unknown: total.unknown,
        failed: total.failed,
        main: activityModel(total.main),
        subagents: activityModel(total.subagents),
        started: total.started,
        finished: total.finished,
      },
    },
  } as const;
}

export type CabinetSectionResult = ReturnType<typeof cabinetReportSection>;
export type CabinetSectionData<S extends ReportSection> = Extract<
  CabinetSectionResult,
  { section: S }
>['report'];
