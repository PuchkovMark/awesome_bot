/** Синхронный выбор работы из хранилища до обработки и побочных эффектов. */
export type PollMaintenance = <T>(select: () => T) => T | undefined;
