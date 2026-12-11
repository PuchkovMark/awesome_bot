import type { FoundPresentationImage, WebAnswer } from '../contracts/presentation-image';
import { cleanText } from '../web-search/public-page';
import { publicUrl } from '../web-search/public-resource';
import {
  roundStatus,
  type SearchStatus,
  type VerifiedCandidate,
  type WebSearch,
} from '../web-search/search';
import { searchKinds, type SearchQuery } from '../web-search/types';
import { readingReferences } from './reading-references';
import type { RuntimeTool, ToolReply } from './registry';

const denied = { text: '{"status":"denied"}', outcome: 'denied' } as const;
const webMarker = /\[\[(material|photo|source):(ref_[a-f0-9]{18})\]\]/gu;
export const asksForSource =
  /(?:источник|ссылк\p{L}*\s+на\s+(?:оригинал|источник)|откуда\s+(?:это|этот|эта|эти|данн)|где\s+(?:прочитал|наш[её]л|взял))/iu;
export function isSourceFollowup(text: string) {
  const question = text
    .replace(/^\s*\[club\d+\|[^\]]+\]/iu, '')
    .replace(/^\s*(?:Пен[её]к|вопрос)[,\s:]+/iu, '')
    .trim();
  return /^(?:(?:(?:дай|пришли|покажи|укажи|скажи|можно)\s+)?(?:источник(?:и)?(?:\s+(?:этого\s+ответа|снимка|фото))?|ссылк[ау]\s+на\s+(?:оригинал|источник))|откуда\s+(?:это|этот\s+снимок|эта\s+информация|эти\s+данные))[.!?\s]*$/iu.test(
    question,
  );
}
export const webAnswerInstruction =
  '\nОформляй результат выполненного веб-поиска по полю status. empty означает, что подходящего результата нет, partial — часть поиска недоступна, unavailable — поиск временно недоступен. limit — проверку прервал предел, selection_unavailable — не удалось сравнить изображения. ' +
  'Отметь использованные источники как [[source:ref_...]], запрошенные ссылки на материалы как [[material:ref_...]], фото для отправки как [[photo:ref_...]]. Подставь выданный ref. Не пиши адреса самостоятельно.';
export const webSearchInstruction =
  '\nДля актуальных фактов и материалов найди web_search или open_web_page через find_tools. ' +
  'Для одного фото вызови web_search с kind=image один раз через run_code с finish=true. Поиск сам проверяет резерв и выбирает снимок. Для фото по присланной ссылке используй open_web_page с kind=image. ' +
  'Запрос должен быть коротким. По присланному фото ищи по видимым признакам. Не передавай поисковикам личные данные, реплики, файлы или закрытые URL. Учитывай неполноту сведений.';

type SearchSession = ReturnType<WebSearch>;
type Evidence = VerifiedCandidate & { readonly kind: SearchQuery['kind'] | 'page' };
type Material = { ref: string; kind: Evidence['kind'] | 'photo' };
interface SearchEvidence {
  readonly status: SearchStatus;
  readonly kind: Evidence['kind'];
  readonly results: readonly Material[];
}

export function webTools(options: {
  readonly session: SearchSession;
  readonly recordMedia?: ((kind: 'image' | 'web') => void) | undefined;
  readonly text: string;
  readonly current: () => boolean;
}) {
  const references = readingReferences<Evidence>();
  const issued = new WeakMap<VerifiedCandidate, string>();
  const photoRefs = new Map<string, string>();
  const summaries = new Map<string, SearchEvidence>();
  const rounds =
    readingReferences<NonNullable<Awaited<ReturnType<SearchSession['search']>>['round']>>();
  const incoming = new Set(
    (options.text.match(/https?:\/\/[^\s<>"\u00ab\u00bb]+/giu) ?? [])
      .map((raw) => publicUrl(raw.replace(/[.,!?;)\]]+$/u, ''))?.href)
      .filter(Boolean),
  );

  function results(
    found: readonly VerifiedCandidate[],
    kind: SearchQuery['kind'],
    round: string | undefined,
    status: SearchStatus,
    fits?: (text: string) => boolean,
    providers?: Readonly<Record<string, string>>,
  ): ToolReply {
    const output: (Material & { title: string; excerpt: string })[] = [];
    const materials: Material[] = [];
    const serialize = () =>
      JSON.stringify({
        status,
        round,
        providers,
        results: output,
      });
    for (const item of found) {
      const ref =
        (item.photo && photoRefs.get(item.photo.base64)) ??
        issued.get(item) ??
        references.issue({ ...item, kind });
      issued.set(item, ref);
      if (item.photo) photoRefs.set(item.photo.base64, ref);
      const material = { ref, kind: item.photo ? ('photo' as const) : kind };
      materials.push(material);
      output.push({
        ...material,
        title: cleanText(item.title, 120),
        excerpt: item.excerpt,
      });
      if (fits && !fits(serialize())) output.pop();
    }
    summaries.set(round ?? 'open:' + (materials[0]?.ref ?? kind), {
      status,
      kind,
      results: materials,
    });
    return fits && (!fits(serialize()) || (!output.length && found.length))
      ? { text: '{}', outcome: 'failed', budgetExhausted: true }
      : { text: serialize() };
  }

  const tools: readonly RuntimeTool[] = [
    {
      name: 'web_search',
      description:
        'Веб-поиск актуальных сведений, картинок, видео, аудио, PDF и товаров. Для поиска нужны query и kind. marketplace ограничивает карточки. reserve принимает round из выдачи для однократного перехода на резерв, когда первый поиск не дал нужного факта.',
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        properties: {
          query: { type: 'string', minLength: 1, maxLength: 260 },
          kind: { type: 'string', enum: searchKinds },
          marketplace: { type: 'string', enum: ['ozon', 'wildberries'] },
          reserve: { type: 'string', maxLength: 32 },
        },
      },
      async execute(args, _context, _call, fits) {
        if (!options.current()) return denied;
        if (typeof args.reserve === 'string') {
          const round = rounds.resolve(args.reserve);
          if (!round || args.query || args.kind || args.marketplace) return denied;
          await options.session.reserve(round);
          return options.current()
            ? results(
                round.found,
                round.query.kind,
                args.reserve,
                roundStatus(round),
                fits,
                round.attempts,
              )
            : denied;
        }
        if (
          typeof args.query !== 'string' ||
          !searchKinds.includes(args.kind as SearchQuery['kind'])
        )
          return denied;
        const kind = args.kind as SearchQuery['kind'];
        if (args.marketplace && kind !== 'product') return denied;
        options.recordMedia?.('web');
        if (kind === 'image') options.recordMedia?.('image');
        const { found, round, status } = await options.session.search({
          query: args.query,
          kind,
          ...(args.marketplace === 'ozon' || args.marketplace === 'wildberries'
            ? { marketplace: args.marketplace }
            : {}),
        });
        if (!options.current()) return denied;
        return results(found, kind, round && rounds.issue(round), status, fits, round?.attempts);
      },
    },
    {
      name: 'open_web_page',
      description:
        'Прочитать фрагмент публичной страницы или получить фото для отправки (kind=image). target — ссылка из сообщения или ref из web_search. query — нужная деталь.',
      access: 'read',
      parameters: {
        type: 'object',
        additionalProperties: false,
        required: ['target'],
        properties: {
          target: { type: 'string', maxLength: 2048 },
          kind: { type: 'string', enum: ['image'] },
          query: { type: 'string', maxLength: 160 },
        },
      },
      async execute(args, _context, _call, fits) {
        if (!options.current() || typeof args.target !== 'string') return denied;
        const given = publicUrl(args.target)?.href;
        const candidate = references.resolve(args.target);
        const url = candidate?.url ?? (given && incoming.has(given) ? given : undefined);
        if (!url) return denied;
        options.recordMedia?.('web');
        if (args.kind === 'image') options.recordMedia?.('image');
        if (args.kind === 'image') {
          const image = candidate?.photo ? candidate : await options.session.openImage(url);
          if (!options.current()) return denied;
          return results(
            image ? [image] : [],
            'image',
            undefined,
            image ? 'ok' : (options.session.stopped() ?? 'empty'),
            fits,
          );
        }
        const page = await options.session.open(
          url,
          typeof args.query === 'string' ? args.query : '',
        );
        if (!options.current()) return denied;
        if (page.kind !== 'ok' || !page.text) {
          const status = options.session.stopped() ?? (page.kind === 'ok' ? 'empty' : page.kind);
          summaries.set('open:' + url, { status, kind: 'page', results: [] });
          return { text: JSON.stringify({ status }) };
        }
        const ref = candidate
          ? args.target
          : references.issue({
              url: page.url,
              title: page.title,
              excerpt: page.text,
              kind: 'page',
            });
        summaries.set('open:' + ref, {
          status: 'ok',
          kind: 'page',
          results: [{ ref, kind: 'page' }],
        });
        for (const limit of [820, 460, 230, 95]) {
          const text = JSON.stringify({
            status: 'ok',
            ref,
            title: page.title,
            text: page.text.slice(0, limit),
          });
          if (!fits || fits(text)) return { text };
        }
        return { text: '{}', outcome: 'failed', budgetExhausted: true };
      },
    },
  ];

  function answerInstruction() {
    const image = [...summaries.values()].findLast((entry) => entry.kind === 'image');
    if (!image) return webAnswerInstruction;
    const photos = image.results.filter((item) => item.kind === 'photo');
    const guidance = {
      ok:
        'Снимок для этой просьбы уже выбран и готов к отправке. Вставь в итоговый ответ выданную метку фото: ' +
        photos.map((item) => '[[photo:' + item.ref + ']]').join(' '),
      empty: 'Поиск завершён. Скажи, что подходящего снимка не нашлось.',
      partial:
        'Поиск выполнен частично. Один поисковик не дал подходящего снимка, другой сейчас недоступен.',
      unavailable: 'Поисковые сервисы временно недоступны. Скажи об этом участнику.',
      limit: 'Проверку прервал лимит. Полнота поиска неизвестна.',
      selection_unavailable: 'Кандидаты получены, но сравнить изображения не удалось.',
      cancelled: 'Поиск прерван.',
      denied: 'По этому запросу поиск не выполнен.',
    };
    return (
      webAnswerInstruction +
      '\n' +
      guidance[image.status] +
      ' Для этого же снимка повторять поиск не нужно.'
    );
  }
  return {
    tools,
    summaries: () => [...summaries.values()],
    instruction: () => (summaries.size ? answerInstruction() : webSearchInstruction),
    answerInstruction,
    finish(text: string): WebAnswer {
      const sources = new Set<string>();
      const photos = new Map<string, FoundPresentationImage>();
      const urls = new Set<string>();
      const response = references.issued().length
        ? text.replace(/https?:\/\/[^\s<>"\u00ab\u00bb]+/giu, '')
        : text;
      const formatted = response
        .replace(webMarker, (_full: string, marker: string, ref: string) => {
          const candidate = references.resolve(ref);
          if (!candidate) return '';
          if (marker === 'photo' && candidate.photo && photos.size < 3) {
            photos.set(ref, candidate.photo);
            sources.add(candidate.photo.source);
            return '';
          }
          const material =
            marker === 'material' && ['audio', 'video', 'pdf', 'product'].includes(candidate.kind);
          if (marker === 'source' || material) {
            sources.add(candidate.url);
            if ((material || asksForSource.test(options.text)) && !urls.has(candidate.url)) {
              urls.add(candidate.url);
              return candidate.url;
            }
          }
          return '';
        })
        .trim();
      const credits = [
        ...new Set([...photos.values()].flatMap((photo) => (photo.credit ? [photo.credit] : []))),
      ];
      return {
        text:
          (formatted ||
            (photos.size
              ? 'Вот найденные фото.'
              : 'Не удалось подтвердить подходящий результат.')) +
          (credits.length ? '\nФото: ' + credits.join(', ') : ''),
        sources: [...sources].slice(0, 6),
        photos: [...photos.values()],
      };
    },
  };
}
