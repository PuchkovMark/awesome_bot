import {
  createContext,
  useContext,
  useRef,
  type FocusEvent,
  useLayoutEffect,
  useState,
} from 'react';
import type {
  MemberPage,
  MemberReport,
  FormFilter,
} from '../../../src/contracts/cabinet-participants';
import type { CabinetPeriod } from '../../../src/contracts/cabinet-reports';
import type { Measure } from '../reports/HistoryChart';
import type { LocalSection } from '../shared/local-route';

export function firstPage(form: FormFilter = 'all'): MemberPage {
  return {
    directory: { form, search: '' },
    sort: 'messages',
    direction: 'desc',
    limit: 10,
    offset: 0,
  };
}

type DirectoryPosition = { user?: string; index: number; y: number };
type Choices = {
  page: MemberPage;
  position: DirectoryPosition | null;
  members: CabinetPeriod;
  overview: CabinetPeriod;
  messages: CabinetPeriod;
  movements: CabinetPeriod;
  report: CabinetPeriod;
  metric: Exclude<Measure, 'tokens'>;
  destination: 'messages' | 'movements' | 'delivered' | null;
};

// Хранятся только параметры экрана. При возврате запрашиваем актуальные данные без старого asOf.
export function createSelection() {
  return { latest: {} as Partial<Choices>, visits: new Map<number, Partial<Choices>>() };
}
export const CabinetSelection = createContext<{
  memory: ReturnType<typeof createSelection>;
  open: (section: LocalSection, initial?: Partial<Choices>) => void;
} | null>(null);

function currentVisit(): number {
  return history.state?.cabinetEntry ?? 0;
}

export function useChoice<K extends keyof Choices>(key: K, initial: Choices[K]) {
  const memory = useContext(CabinetSelection)?.memory;
  const [visit] = useState(currentVisit);
  const [value, set] = useState<Choices[K]>(() => {
    const saved = memory?.visits.get(visit)?.[key];
    return saved !== undefined ? saved : (memory?.latest[key] ?? initial);
  });
  useLayoutEffect(() => {
    if (!memory) return;
    const choices = memory.visits.get(visit) ?? {};
    choices[key] = value;
    if (key === 'page' && choices.page?.asOf !== undefined) {
      choices.page = { ...choices.page };
      delete choices.page.asOf;
    }
    memory.latest[key] = choices[key];
    memory.visits.set(visit, choices);
  }, [memory, visit, key, value]);
  return [value, set] as const;
}

// Карточка скрывает таблицу, соседний отчёт её размонтирует. В обоих случаях
// возвращаемся к ID после появления строк, а не к тому же номеру в новом составе.
export function useDirectoryPosition(
  selected: string | undefined,
  report?: Pick<MemberReport, 'members'>,
) {
  const memory = useContext(CabinetSelection)?.memory;
  const [visit] = useState(currentVisit);
  const notice = useRef<HTMLParagraphElement>(null);
  const pending = useRef(memory?.visits.get(visit)?.position);
  const previousRows = useRef<MemberReport['members']>(undefined);
  const last = useRef(pending.current);
  function remember(event: FocusEvent<HTMLElement>) {
    const user = event.target.dataset.user;
    if (user)
      last.current = {
        user,
        y: window.scrollY,
        index: report?.members.findIndex((row) => row.user === user) ?? -1,
      };
  }
  useLayoutEffect(() => {
    if (selected) {
      if (notice.current) notice.current.textContent = '';
      previousRows.current = report?.members;
      pending.current = {
        user: selected,
        index: report?.members.findIndex((row) => row.user === selected) ?? -1,
        y: history.state?.memberScroll ?? window.scrollY,
      };
      window.scrollTo?.(0, 0);
    }
  }, [selected]);
  useLayoutEffect(
    () => () => {
      const choices = memory?.visits.get(visit);
      if (choices)
        choices.position = pending.current ?? {
          ...(last.current ?? { index: -1 }),
          y: window.scrollY,
        };
    },
    [memory, visit],
  );
  function restore(table: HTMLElement) {
    const saved = pending.current;
    if (!saved || selected) return;
    // Сначала видны прежние строки. После сверки участник может выпасть из фильтра.
    const cached = previousRows.current && previousRows.current === report?.members;
    if (!cached) {
      pending.current = null;
      previousRows.current = undefined;
    }
    const links = [...table.querySelectorAll<HTMLButtonElement>('.participant-link')];
    const original = links.find((link) => link.dataset.user === saved.user);
    if (!cached && notice.current && saved.index >= 0 && !original)
      notice.current.textContent = 'Список обновился. Участника больше нет на этой странице.';
    // При возврате из другого раздела навигация уже поставила фокус на заголовок.
    const sectionTitle = table.closest('.page-body')?.querySelector('.section-heading h1');
    if (document.activeElement !== document.body && document.activeElement !== sectionTitle) return;
    const nearest = links[Math.min(saved.index, links.length - 1)];
    const heading = table.closest('section')?.querySelector<HTMLElement>('h3');
    (original ?? nearest ?? heading)?.focus({ preventScroll: true });
    window.scrollTo?.(0, saved.y);
  }
  return { notice, remember, restore };
}
