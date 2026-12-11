import { ChatBudget } from './ChatBudget';
import { ChatReconnection, ResetReceipt } from './ChatReconnection';
import { ChatSettings } from './ChatSettings';
import { useEffect, useState } from 'react';
import type {
  CabinetChat,
  CabinetDiagnostics,
  CabinetTrace,
} from '../../src/contracts/cabinet-bot';
import type { CabinetClient } from './api';

const labels: Record<string, string> = {
  allowed: 'Ожидает подтверждения',
  pending_checks: 'Идёт проверка',
  delivered: 'Доставлено',
  unknown: 'Не подтверждено',
  failed: 'Ошибка',
  suppressed: 'Отправка пропущена',
  complete: 'Ответ подготовлен',
  partial_delivery: 'Доставлено частично',
  quota_exhausted: 'Исчерпана квота обращений',
  token_budget_exhausted: 'Исчерпан бюджет токенов',
  unsuccessful: 'Ошибка модели или поставщика',
  mention: 'Упоминание бота',
  reply: 'Ответ на сообщение',
  name: 'Обращение по имени',
  direct_message: 'Личное обращение',
  photo_model: 'Фото передано модели',
  message: 'В обращении',
  image_order: 'Заказ рисунка',
  image_attempt: 'Вызов генератора',
  image_result: 'Результат генерации',
  image_used: 'Изображение использовано',
  search: 'Поиск',
  serper: 'Serper',
  tavily: 'Tavily',
  page: 'Открытие страницы',
  ready: 'Получено',
  started: 'Начато',
  ok: 'Успешно',
  empty: 'Пустая выдача',
  quota: 'Отказ по квоте',
  answer: 'Для ответа',
  slide: 'Для слайда',
  generated: 'Создано генератором',
  attachment: 'Готовое вложение',
  internet: 'Из интернета',
  image: 'Изображения',
  facts: 'Сведения',
  video: 'Видео',
  audio: 'Аудио',
  pdf: 'PDF',
  product: 'Товары',
};
const label = (code: string) => labels[code] ?? code;
function Trace({ trace }: { trace: CabinetTrace | null }) {
  if (!trace) return <p>Нет доступной диагностики за срок хранения.</p>;
  return (
    <>
      <p>
        {new Date(trace.at).toLocaleString('ru', { timeZone: 'UTC' })} UTC · {label(trace.delivery)}
      </p>
      <p>
        {[trace.cause, trace.reason]
          .filter((v) => v != null)
          .map(label)
          .join(' · ')}
      </p>
      {trace.media.length > 0 && (
        <ul>
          {trace.media.map((e, i) => (
            <li key={i}>
              {[e.operation, e.source, e.outcome]
                .filter((v) => v != null)
                .map(label)
                .join(' · ')}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
export function ChatDetails({
  chat,
  client,
  back,
  refresh,
}: {
  chat: CabinetChat;
  client: CabinetClient;
  back: () => void;
  refresh: () => void;
}) {
  const [diagnostics, setDiagnostics] = useState<CabinetDiagnostics | string>(
    'Загружаем диагностику…',
  );
  const [reload, setReload] = useState(0);
  useEffect(() => {
    let current = true;
    void client
      .detail({ operation: 'diagnostics', chatId: chat.chatId, generation: chat.generation })
      .then((data) => {
        if (current) setDiagnostics(data);
      })
      .catch((error: unknown) => {
        if (current)
          setDiagnostics(
            error instanceof Error ? error.message : 'Данные бота временно недоступны',
          );
      });
    return () => {
      current = false;
    };
  }, [client, chat.chatId, chat.generation, reload]);
  return (
    <section className="chat-details">
      <button className="subtle" onClick={back}>
        К списку диалогов
      </button>
      <h2>{chat.title ?? chat.chatId}</h2>
      <p>
        {chat.chatId} · Поколение {chat.generation}
      </p>
      {chat.state === 'uncertain' && (
        <ChatReconnection chat={chat} client={client} refresh={refresh} />
      )}
      {chat.state === 'active' && <ResetReceipt client={client} chat={chat} />}
      {chat.state === 'active' && <ChatSettings key={reload} client={client} chat={chat} />}
      {chat.state === 'active' && (
        <ChatBudget key={'budget' + reload} chat={chat} client={client} />
      )}
      <h3>Последний подтверждённый ответ</h3>
      {typeof diagnostics === 'string' ? (
        <p role="status">{diagnostics}</p>
      ) : (
        <>
          <Trace trace={diagnostics.delivered} />
          <h3>Последнее обращение</h3>
          <Trace trace={diagnostics.latest} />
        </>
      )}
      <button className="subtle" onClick={() => setReload((v) => v + 1)}>
        Обновить карточку
      </button>
    </section>
  );
}
