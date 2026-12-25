import { useRef } from 'react';
import type { CabinetChats } from '../../../src/contracts/cabinet-bot';
import type { MemberChatList } from '../../../src/contracts/cabinet-participants';
import { useLiveRead } from '../shared/live/useLiveRead';

// Переход между разделами одной беседы на короткое время оставляет список без отметки.
// Сравниваем с последней успешной проверкой, сохраняя подписи при обновлении показателей.
export function useChatList<T extends CabinetChats | MemberChatList>(
  identity: string | object,
  stamp: string | undefined,
  reload: number,
  read: (signal: AbortSignal) => Promise<T>,
  mode: 'live' | 'verify' = 'live',
) {
  const version = stamp === undefined ? undefined : [mode, stamp, reload].join('/');
  const last = useRef<{ version: typeof version; reload: number; data: T }>(undefined);
  const result = useLiveRead(
    identity,
    version,
    async (background, signal) => {
      const previous = background && last.current?.reload === reload ? last.current : undefined;
      if (previous && previous.version === version) return previous;
      const response = await read(signal);
      const data = { ...response, chats: response.chats.map((row) => ({ ...row })) };
      if (previous) {
        const labels = new Map(previous.data.chats.map((row) => [row.chatId, row]));
        for (const row of data.chats) {
          const old = labels.get(row.chatId);
          if (old && old.generation === row.generation) {
            row.title = old.title;
            if ('mode' in row && 'mode' in old) row.mode = old.mode;
          }
        }
      }
      const page = { version, reload, data };
      if (!signal.aborted) last.current = page;
      return page;
    },
    identity,
    mode === 'live',
  );
  if (!result) return;
  const page = result.data;
  // Подписи можно сохранить во время чтения. Допуск к диагностике требует ответа именно на эту сверку.
  return {
    ...result,
    data: page?.data,
    current:
      version !== undefined && page?.version === version && !result.error && !result.refreshing,
  };
}
