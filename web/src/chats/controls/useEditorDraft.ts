import type { ControlState } from '../../../../src/contracts/cabinet-controls';
import { createContext, useContext, useEffectEvent, useLayoutEffect, useState } from 'react';
import type { PassportSection } from '../../../../src/contracts/chat-passport';
import type { CabinetClient } from '../../shared/api';
import type { useCabinetWatch } from '../../shared/live/useCabinetWatch';

export type PassportDraft = {
  kind: 'passport';
  section: PassportSection;
  value: string;
  revision: number;
};
export type PollDraft = {
  kind: 'poll';
  compose: string;
  title: string;
  variants: string;
  at: string;
  consent: boolean;
  mode: ControlState['pollMode'];
  zone: string;
};
export type ReminderDraft = {
  kind: 'reminder';
  text: string;
  at: string;
  draft: { id: number; token: string } | null;
  expected: string;
  zone: string;
};
type Draft = PassportDraft | PollDraft | ReminderDraft;
type Saved = {
  client: CabinetClient;
  identity: string;
  guard: string;
  settings: string;
  draft: Draft;
};
type Editor = {
  draft: Draft | undefined;
  change: (draft: Draft | undefined) => void;
};
export const DraftEditor = createContext<Editor | null>(null);

// У повторной проверки новый номер попытки, но привязка ввода остаётся прежней.
export function useEditorDraft(
  client: CabinetClient,
  watch: ReturnType<typeof useCabinetWatch>,
): Editor {
  const [saved, store] = useState<Saved>();
  const { identity, guard, changes, access } = watch;
  const settings = changes?.settings;
  const expired =
    saved &&
    (saved.client !== client ||
      saved.identity !== identity ||
      access === 'denied' ||
      (access === 'open' && (guard !== saved.guard || settings !== saved.settings)));
  if (expired) store(undefined);
  return {
    draft: expired ? undefined : saved?.draft,
    change(draft) {
      if (!draft) store((current) => (current === saved ? undefined : current));
      else if (guard && settings && access === 'open')
        store({ client, identity, guard, settings, draft });
    },
  };
}

// Снимок нужен только при повторном открытии после проверки доступа.
// Обычные обновления не подменяют локальную редакцию формы.
export function useDraftBackup(draft: PollDraft | ReminderDraft | undefined) {
  const editor = useContext(DraftEditor);
  const save = useEffectEvent((value: typeof draft) => editor?.change(value));
  useLayoutEffect(() => save(draft), [draft]);
}
