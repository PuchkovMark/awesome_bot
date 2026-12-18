// Запускается через stdin. Использует только временную БД, локальные модули и подмены.
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';
const fromImage = (path) => import(new URL(path, import.meta.url).href);
const { openStorage } = await fromImage('./dist/storage/index.js');
const { disclosureStore } = await fromImage('./dist/storage/chat-disclosure-store.js');
const { createLifecycleService } = await fromImage('./dist/core/index.js');
const { createChatOnboarding } = await fromImage('./dist/core/chat-onboarding/service.js');
const { previousMessagePhotoDisclosure } = await fromImage(
  './dist/core/chat-onboarding/introduction-text.js',
);
const { vkMessagePhoto } = await fromImage('./dist/channels/vk/message-photo.js');
const { prepareRequest } = await fromImage('./dist/llm/validation.js');
const { questionImageTokens } = await fromImage('./dist/contracts/message-image.js');
const { photoProductGate } = await fromImage('./dist/web-search/photo-product-query.js');
const { requestPrivacy } = await fromImage('./dist/web-search/request-privacy.js');
const { webSearch } = await fromImage('./dist/web-search/search.js');

const storage = await openStorage(':memory:');
const stop = new AbortController();
const signals = { signal: stop.signal, isCurrent: () => !stop.signal.aborted };
const peer = 2000000009;
const chat = 'vk:' + peer;
const lifecycle = createLifecycleService({
  storage,
  ownerId: 'vk:73',
  source: {
    async observe() {
      return { bot: 'present', confidence: 'confirmed' };
    },
  },
});
const scope = (await lifecycle.verify(chat)).scope;
const other = (await lifecycle.verify('vk:' + (peer + 1))).scope;
const disclosures = disclosureStore(storage);
disclosures.register(
  {
    provider: 'OpenCode Go',
    dataPolicy: 'test',
    storagePolicy: 'test',
    detailsText: previousMessagePhotoDisclosure,
    detailsUrl: 'https://example.test/details',
    ownerContact: 'Тест',
    change: 'material',
  },
  1,
);
let notices = 0;
const onboarding = createChatOnboarding({
  storage,
  lifecycle,
  provider: 'OpenCode Go',
  groups: () => [chat],
  describeRights: () => 'Тест',
  signal: stop.signal,
  intervalMs: 5,
  port: {
    writing: async () => 'allowed',
    publish: async () => ({ kind: 'delivered', receipt: String(++notices) }),
    hasAdministration: async () => false,
    confirm: async () => false,
  },
});
const running = onboarding.run();
async function ready(check) {
  for (let i = 0; i < 150; i++) {
    if (check()) return;
    await delay(20);
  }
  throw Error('Не дождался публикации условий');
}
try {
  await ready(() => onboarding.gate(scope).version === 1);
  assert.equal(onboarding.photoDisclosed(scope, 1), false);
  onboarding.configurePhotos();
  onboarding.configurePhotos();
  assert.equal(onboarding.photoDisclosed(scope, 2), false);
  await ready(() => onboarding.photoDisclosed(scope, 2));
  assert.equal(notices, 2);
  assert.equal(onboarding.photoDisclosed(other, 2), false);
  assert.equal(onboarding.photoDisclosed(scope, 1), false);
  const source = { messageId: '8', timestamp: 2000, userId: 'vk:73' };
  const bytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC',
    'base64',
  );
  for (const count of [1, 2, 9, 10]) {
    const start = performance.now();
    const photos = Array.from({ length: count }, (_, i) => ({
      type: 'photo',
      photo: {
        id: i + 1,
        owner_id: 73,
        sizes: [
          {
            width: 1,
            height: 1,
            url: 'https://example.userapi.com/' + i + '?key=private-attachment-203',
          },
        ],
      },
    }));
    const refs = photos.map((a) => '73:' + a.photo.id);
    const expected = count === 1 ? refs[0] : refs;
    let available = true,
      downloads = 0;
    const lookup = vkMessagePhoto(
      {
        request: async () => ({
          items: available
            ? [
                {
                  peer_id: peer,
                  from_id: 73,
                  conversation_message_id: 8,
                  date: 2,
                  attachments: photos,
                },
              ]
            : [],
        }),
      },
      async () => {
        downloads++;
        return new Response(bytes);
      },
    );
    assert.equal(
      (await lookup(other, source, source, expected, signals)).kind,
      'question_unavailable',
    );
    const found = await lookup(scope, source, source, expected, signals);
    assert.equal(downloads, 0);
    if (count === 10) {
      assert.equal(found.kind, 'multiple_photos');
      continue;
    }
    const data = await found.download();
    const user = {
      role: 'user',
      text: 'Сравни снимки',
      ...(count === 1 ? { image: data } : { images: data }),
    };
    const { body } = prepareRequest(
      { messages: [user], sessionId: 'album-203', system: 'Test', maxOutputTokens: 64 },
      'deepseek-v4.1-flash',
      true,
    );
    assert.equal(
      JSON.parse(body).messages[1].content.filter((x) => x.type === 'image_url').length,
      count,
    );
    assert.ok(!body.includes('private-attachment-203'));
    assert.equal(downloads, count);
    available = false;
    assert.equal(
      (await lookup(scope, source, source, expected, signals)).kind,
      'question_unavailable',
    );
    console.log(
      JSON.stringify({
        count,
        bytes: count * bytes.length,
        mediaEstimate: questionImageTokens(user),
        requestBytes: Buffer.byteLength(body),
        ms: Math.round((performance.now() - start) * 100) / 100,
      }),
    );
  }
  const gate = photoProductGate(async () => true);
  const query = gate.issue({ scope: 'ozon', category: 'насос' });
  const { searxng } = await fromImage('./dist/web-search/marketplaces/searxng.js');
  const sent = [];
  const search = (online) =>
    webSearch({
      market: searxng(async (url, init) => {
        sent.push([url, Object.fromEntries(new URLSearchParams(init.body))]);
        return online ? Response.json({ results: [] }) : new Response(null, { status: 503 });
      }),
    })(stop.signal, () => true, undefined, undefined, requestPrivacy(gate));
  assert.equal((await search(false).search(query)).status, 'unavailable');
  assert.equal((await search(true).search(query)).status, 'empty');
  const expected = [
    'http://127.0.0.1:8888/search',
    { q: 'site:ozon.ru насос', language: 'ru-RU', format: 'json', pageno: '1' },
  ];
  assert.deepEqual(sent, [expected, expected]);
} finally {
  stop.abort();
  await running;
  await storage.close();
}
