import { Button, Dialog, DialogActions, DialogContent, DialogTitle } from '@mui/material';
import {
  createContext,
  useContext,
  useLayoutEffect,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react';
import type {
  MemberCardData,
  MemberSelection,
} from '../../../../src/contracts/cabinet-participants';
import { CabinetError, type CabinetClient } from '../../shared/api';
import { useOverlayBack } from '../../shared/useOverlayBack';

export const ConcealImages = createContext(false);
type ImageAccess = {
  rejected: ReadonlySet<string>;
  reject: (key: string) => void;
};
type PictureProps = ImageAccess & {
  client: CabinetClient;
  target: MemberSelection;
  imageKey: string;
  title: string;
};
function Picture({
  client,
  target,
  imageKey,
  title,
  preview,
  reject,
}: { preview: boolean } & PictureProps) {
  const { chatId, generation, user, period, view } = target;
  const concealed = useContext(ConcealImages);
  const [src, setSrc] = useState<string>();
  const [attempt, retry] = useState(0);
  const onRejected = useEffectEvent(reject);
  const host = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    const load = () => {
      void client
        .detail(
          {
            operation: 'member_image',
            chatId,
            generation,
            period,
            view,
            user,
            key: imageKey,
            preview,
          },
          signal,
        )
        .then((r) => {
          if (!signal.aborted) setSrc('data:' + r.mediaType + ';base64,' + r.base64);
        })
        .catch((error: unknown) => {
          if (signal.aborted) return;
          if (
            error instanceof CabinetError &&
            ['forbidden', 'sign_in_required', 'stale_request'].includes(error.reason)
          )
            onRejected(imageKey);
          else setSrc('');
        });
    };
    if (preview && host.current && typeof IntersectionObserver !== 'undefined') {
      const observer = new IntersectionObserver((entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          observer.disconnect();
          load();
        }
      });
      observer.observe(host.current);
      return () => {
        observer.disconnect();
        controller.abort();
      };
    }
    load();
    return () => controller.abort();
  }, [client, chatId, generation, user, period, view, imageKey, preview, attempt]);
  return (
    <span ref={host} className={preview ? 'person-preview' : 'person-original'}>
      {concealed ? null : src ? (
        <img src={src} alt={title} />
      ) : src === undefined ? (
        <span role="status">Загрузка…</span>
      ) : preview ? (
        'Нет миниатюры'
      ) : (
        <span role="status">
          Изображение недоступно.{' '}
          <Button
            onClick={() => {
              setSrc(undefined);
              retry((n) => n + 1);
            }}
          >
            Повторить
          </Button>
        </span>
      )}
    </span>
  );
}
export function MemberPicture(props: PictureProps) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  const concealed = useContext(ConcealImages);
  useLayoutEffect(() => {
    if (concealed) setOpen(false);
  }, [concealed]);
  useOverlayBack(open, close);
  const { target: t, title, imageKey } = props;
  if (props.rejected.has(imageKey)) return <span>Изображение недоступно.</span>;
  const identity = [t.chatId, t.generation, t.view, t.user, t.period, imageKey].join('/');
  return (
    <>
      <button
        className="person-tile"
        aria-label={'Открыть · ' + title}
        onClick={() => setOpen(true)}
      >
        <Picture key={identity} {...props} preview />
        <span>{title}</span>
      </button>
      <Dialog
        className="participant-dialog"
        open={open && !concealed}
        onClose={close}
        maxWidth="md"
        aria-label={title}
      >
        {open && !concealed && (
          <>
            <DialogTitle>{title}</DialogTitle>
            <DialogContent>
              <Picture key={identity} {...props} preview={false} />
            </DialogContent>
            <DialogActions>
              <Button onClick={close}>Закрыть</Button>
            </DialogActions>
          </>
        )}
      </Dialog>
    </>
  );
}
const date = new Intl.DateTimeFormat('ru-RU', {
  day: 'numeric',
  month: 'short',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'UTC',
});
export function MemberGallery({
  data,
  client,
  change,
  rejected,
  reject,
}: ImageAccess & {
  data: MemberCardData;
  client: CabinetClient;
  change: (offset: number) => void;
}) {
  const { gallery, offset } = data;
  const { items, edits, available, next } = gallery;
  return (
    <section className="person-gallery" aria-label="Рисунки участника">
      <h3>Рисунки за период · {gallery.count}</h3>
      <p className="member-note">
        Из них правок · {edits}. {gallery.partial && 'За часть периода учёт неполный.'}
      </p>
      {available === null ? (
        <p>Просмотр работ недоступен.</p>
      ) : (
        <>
          <p>В архиве за последние 30 суток · {available}</p>
          {items.length > 0 && (
            <div className="person-tiles">
              {items.map((item) => (
                <MemberPicture
                  key={data.period + '/' + item.id}
                  rejected={rejected}
                  reject={reject}
                  target={data}
                  client={client}
                  imageKey={'drawing-' + item.id}
                  title={
                    (item.kind === 'edit' ? 'Правка' : 'Рисунок') +
                    ' · ' +
                    date.format(item.created) +
                    ' UTC'
                  }
                />
              ))}
            </div>
          )}
          {offset > 0 && (
            <Button onClick={() => change(Math.max(0, offset - 12))}>Предыдущие работы</Button>
          )}
          {next !== null && <Button onClick={() => change(next)}>Следующие работы</Button>}
        </>
      )}
    </section>
  );
}
