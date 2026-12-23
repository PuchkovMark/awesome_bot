import { expect, test, vi } from 'vitest';
import { answer, fixture, mention, peer, until } from './helpers/application-response-fixture';
import { toolCall } from './helpers/application-chat-actions';
import { webSearch } from '../src/web-search/search';
import { weatherService } from '../src/weather/session';
import { parseForecast } from '../src/weather/forecast';
import { weatherNow, weatherData, voronezh } from './fixtures/weather';

function setup(ok = true) {
  const read = vi.fn(async (_place: typeof voronezh) =>
    ok ? parseForecast(weatherData(), weatherNow) : undefined,
  );
  const weather = weatherService(read, () => weatherNow);
  return { read, weather };
}
const get = (extra: object = {}) =>
  toolCall('get_weather', { city: 'Воронеж', view: 'current', ...extra });
test('в беседе продолжение без названия города использует один прогноз, без поиска', async () => {
  const { weather, read } = setup();
  const provider = vi.fn(async () => []);
  const app = await fixture({
    weather,
    webSearch: webSearch({ serper: provider, tavily: provider }),
    modelContextTokens: 32768,
  });
  try {
    app.complete
      .mockResolvedValueOnce(get({ view: 'daily', count: 7 }))
      .mockResolvedValueOnce({ ...answer, text: 'По Воронежу на неделе холодно.' });
    const first = await app.trace(app.submit(mention + ' погода на неделю Воронеж'), 12000);
    expect(first.payload.publication.status).toBe('delivered');
    expect(app.sends.at(-1)?.text).not.toMatch(/open-meteo\.com|creativecommons|https?:/iu);
    const parent = app.sends.at(-1)!;
    app.complete
      .mockResolvedValueOnce(get())
      .mockResolvedValueOnce({ ...answer, text: 'В Воронеже в 16:30 −9,5 °C.' });
    await app.trace(app.submit('поищи актуальную погоду плиз', 41, parent), 12000);
    const inputs = app.complete.mock.calls.map(([req]) => req);
    expect(inputs[2]?.tools?.some((t) => t.name === 'get_weather')).toBe(true);
    expect(JSON.stringify(inputs[2]?.messages)).toContain('По Воронежу');
    expect(JSON.stringify(inputs[3]?.messages)).toContain('-13.8');
    expect(read).toHaveBeenCalledTimes(1);
    expect(read.mock.calls[0]?.at(0)).toEqual(voronezh);
    app.complete
      .mockResolvedValueOnce(get({ view: 'hourly', hour: 18, count: 3 }))
      .mockResolvedValueOnce({ ...answer, text: 'К вечеру в Воронеже вероятны осадки.' });
    await app.trace(app.submit('Зонт вечером захватить?', 41, app.sends.at(-1)), 12000);
    expect(read).toHaveBeenCalledTimes(1);
    app.complete
      .mockResolvedValueOnce(get({ city: 'Тула' }))
      .mockResolvedValueOnce({ ...answer, text: 'В Туле в 16:30 −9,5 °C.' });
    await app.trace(app.submit('А если поеду в Тулу?', 42, app.sends.at(-1)), 12000);
    expect(read.mock.calls.map(([place]) => place.city)).toEqual(['Воронеж', 'Тула']);
    expect(provider).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 30000);
test('личка без поисковых ключей получает погоду напрямую', async () => {
  const { weather, read } = setup();
  const app = await fixture({ weather, maintainLease: true, modelContextTokens: 32768 });
  try {
    app.at(1000);
    app.complete
      .mockResolvedValueOnce(get({ view: 'hourly', hour: 18, count: 3 }))
      .mockResolvedValueOnce({
        ...answer,
        text: 'В Воронеже после 18:00 вероятность осадков 30 %.',
      });
    app.submit('В Воронеже вечером зонт захватить?', 41, undefined, 41);
    await until(() =>
      expect(app.sends.some((m) => m.peer_id === 41 && m.text?.includes('осадков 30 %'))).toBe(
        true,
      ),
    );
    expect(app.sends.at(-1)?.text).not.toMatch(/https?:/iu);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    await app.close();
  }
}, 18000);
test('недоступность источника не запускает резервный поиск, повтор в том же ходе бесплатен', async () => {
  const { weather, read } = setup(false);
  const provider = vi.fn(async () => []);
  const app = await fixture({
    weather,
    webSearch: webSearch({ serper: provider, tavily: provider }),
  });
  try {
    app.complete
      .mockResolvedValueOnce(get())
      .mockResolvedValueOnce(get({ view: 'daily' }))
      .mockResolvedValueOnce({ ...answer, text: 'Прогноз сейчас недоступен.' });
    await app.trace(
      app.submit(mention + ' Как там Воронеж, уже можно без шапки?', 41, undefined, peer),
      12000,
    );
    expect(read).toHaveBeenCalledTimes(1);
    expect(app.sends.at(-1)?.text).not.toContain('open-meteo.com');
    expect(provider).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 20000);

test('уточнение региона через каталог не требует прогноза', async () => {
  const { weather, read } = setup();
  const app = await fixture({ weather, modelContextTokens: 16000 });
  try {
    app.complete
      .mockResolvedValueOnce(toolCall('find_tools', { query: 'get_weather' }))
      .mockResolvedValueOnce(get({ city: 'Киров' }))
      .mockResolvedValueOnce({ ...answer, text: 'Какой регион имеешь в виду?' });
    const trace = await app.trace(app.submit(mention + ' В Кирове без капюшона можно?'), 12000);
    expect(trace.payload.publication.status).toBe('delivered');
    expect(JSON.stringify(app.complete.mock.calls.at(-1)?.[0].messages)).toContain(
      'clarify_region',
    );
    expect(read).not.toHaveBeenCalled();
  } finally {
    await app.close();
  }
}, 20000);

test('у прогноза и афиши разные источники', async () => {
  const { weather, read } = setup();
  const provider = vi.fn(async (_query: import('../src/web-search/types').SearchQuery) => [
    { url: 'https://museum.example/program', title: 'Программа', excerpt: 'Фестиваль в субботу' },
  ]);
  const app = await fixture({
    weather,
    webSearch: webSearch({ serper: provider }),
    modelContextTokens: 32768,
  });
  try {
    app.complete
      .mockResolvedValueOnce(get())
      .mockResolvedValueOnce(toolCall('search_facts', { query: 'афиша музея' }))
      .mockResolvedValueOnce({ ...answer, text: 'В Воронеже −9,5 °C. В субботу фестиваль.' });
    const trace = await app.trace(
      app.submit(mention + ' Как одеться в Воронеже и что в афише музея?'),
      12000,
    );
    expect(trace.payload.publication.status).toBe('delivered');
    expect(read).toHaveBeenCalledTimes(1);
    expect(provider.mock.calls.map(([query]) => query.query)).toEqual(['афиша музея']);
    expect(app.sends.at(-1)?.text).not.toMatch(/open-meteo\.com|creativecommons|https?:/iu);
  } finally {
    await app.close();
  }
}, 20000);

test('в разделе плана прогноз не содержит автоматической ссылки', async () => {
  const { weather, read } = setup();
  const app = await fixture({ weather, modelContextTokens: 64000 });
  try {
    app.complete
      .mockResolvedValueOnce(
        toolCall('start_long_task', { title: 'Встреча', stages: ['Погода', 'Выбор места'] }),
      )
      .mockResolvedValueOnce(get())
      .mockResolvedValueOnce({ ...answer, text: 'Сейчас в Воронеже −9,5 °C, данные на 16:30.' })
      .mockResolvedValueOnce({ ...answer, text: 'Выбираю зал.' });
    const trace = await app.trace(
      app.submit(mention + ' Составь план встречи и учти погоду в Воронеже.'),
      16000,
    );
    expect(trace.payload.publication.status).toBe('delivered');
    expect(read).toHaveBeenCalledOnce();
    expect(app.sends.at(-1)?.text).not.toMatch(/open-meteo\.com|creativecommons|https?:/iu);
  } finally {
    await app.close();
  }
}, 25000);

test('сервис погоды и ссылка по просьбе доступны без нового сетевого запроса', async () => {
  const { weather, read } = setup();
  const app = await fixture({ weather, modelContextTokens: 32768 });
  try {
    app.complete
      .mockResolvedValueOnce(get())
      .mockResolvedValueOnce({ ...answer, text: 'В Воронеже −9,5 °C.' });
    await app.trace(app.submit(mention + ' как погода в Воронеже?'), 12000);
    expect(app.sends.at(-1)?.text).toBe('В Воронеже −9,5 °C.');
    expect(JSON.stringify(app.complete.mock.calls[1]?.[0].messages)).not.toMatch(
      /open-meteo\.com|creativecommons/iu,
    );
    for (const link of [false, true]) {
      app.complete
        .mockResolvedValueOnce(toolCall('get_weather', { view: 'source', link }))
        .mockResolvedValueOnce({ ...answer, text: 'Беру данные у Open-Meteo.' });
      await app.trace(
        app.submit(link ? 'Дай ссылку на сервис' : 'Откуда прогноз?', 41, app.sends.at(-1)),
        12000,
      );
      const sent = app.sends.at(-1)?.text;
      expect(sent).toContain('Open-Meteo');
      expect(sent?.match(/https?:\/\//gu)?.length ?? 0).toBe(link ? 1 : 0);
      if (link) expect(sent).toContain('https://open-meteo.com/');
      expect(read).toHaveBeenCalledOnce();
    }
  } finally {
    await app.close();
  }
}, 35000);

test('повтор о следующей неделе из старой переписки сохраняет город и не копирует адреса', async () => {
  const now = Date.parse('2026-12-21T13:34:00Z');
  const read = vi.fn(async () => parseForecast(weatherData('2026-12-21T16:30'), now));
  const app = await fixture({
    weather: weatherService(read, () => now),
    modelContextTokens: 32768,
  });
  try {
    const licence = '[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/)';
    app.complete.mockResolvedValueOnce({ ...answer, text: 'Воронеж, старый прогноз.' });
    await app.trace(app.submit(mention + ' напомню старый прогноз по Воронежу. ' + licence), 12000);
    const parent = app.sends.at(-1);
    const text = 'В Воронеже пока есть прогноз только до 27 декабря.';
    app.complete.mockResolvedValueOnce(get({ view: 'next_week' })).mockResolvedValueOnce({
      ...answer,
      text: text + '\n' + licence + ' · <https://open-meteo.com/>',
    });
    await app.trace(app.submit('А что на следующей неделе?', 41, parent), 12000);
    const messages = app.complete.mock.calls.at(-1)![0].messages;
    expect(JSON.stringify(messages)).toContain('creativecommons.org');
    const detail = messages.findLast((m) => m.role === 'tool');
    expect(JSON.parse(detail!.text!)).toMatchObject({
      status: 'out_of_range',
      view: 'next_week',
      city: 'Воронеж',
      from: '2026-12-28',
      availableThrough: '2026-12-27',
    });
    expect(detail!.text).not.toContain('"rows"');
    expect(app.sends.at(-1)?.text).toBe(text);
    expect(read).toHaveBeenCalledOnce();
  } finally {
    await app.close();
  }
}, 30000);
