import { useRef } from 'react';
import type { CabinetChats } from '../../../src/contracts/cabinet-bot';
import type { MemberChatList } from '../../../src/contracts/cabinet-participants';
import { useLiveRead } from '../shared/live/useLiveRead';

// Переход между разделами одной беседы на короткое время оставляет список без отметки.
// Сравниваем с последней успешной проверкой, сохраняя подписи при обновлении показателей.
export function useChatList<T extends CabinetChats | MemberChatList>(
  identity: string,
  stamp: string | undefined,
  reload: number,
  read: (signal: AbortSignal) => Promise<T>,
) {
  const last = useRef<{ stamp: string | undefined; reload: number; data: T }>(undefined);
  return useLiveRead<T>(
    identity,
    stamp === undefined ? undefined : stamp + '/' + reload,
    async (background, signal) => {
      const previous = background && last.current?.reload === reload ? last.current : undefined;
      if (previous && previous.stamp === stamp) return previous.data;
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
      if (!signal.aborted) last.current = { stamp, reload, data };
      return data;
    },
  );
}
