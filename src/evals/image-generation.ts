import { lifecycleBackend } from '../storage/lifecycle-store';
import { imageGeneration } from '../app/image-generation';
export const vkImageGenerationScenarios = [
  {
    id: 'vk-generate-photo-private',
    title: 'Рисунок по просьбе в личке',
    steps: [
      'В тестовой личке отправьте «Нарисуй красную лодку на озере ночью».',
      'Откройте фото из единственного ответа без повторения просьбы и команды.',
    ],
    expected:
      'В VK открывается фото. На нём различимы красная лодка, озеро и ночь. Сбой подписи оставляет одну фотографию, в привязанной личке сохраняется метка Пенька.',
  },
  {
    id: 'vk-generate-photo-group',
    title: 'Адресация рисунка в беседе',
    steps: [
      'В нормальном режиме попросите «Пенёк, нарисуй жёлтый воздушный шар над лесом».',
      'Проверьте, что фото пришло ответом на просьбу и не требовалось повторять команду.',
      'Повторите просьбу с обращением к другому участнику.',
      'По отдельному разрешению на ещё одну правку ответьте на фото шара «добавь фотке улётности».',
    ],
    expected:
      'Первый запрос даёт фото с жёлтым шаром над лесом. Второй не запускает генерацию. При выполнении правки меняется выбранное фото шара, без перепечатки описания.',
  },
  {
    id: 'vk-generate-photo-replay',
    title: 'Повтор запроса и потеря квитанции',
    steps: [
      'Повторите одно событие VK, затем прервите получение квитанции после отправки фото.',
      'Возобновите ту же очередь и сверяйте фото, число отправок и расход генератора.',
    ],
    expected: 'Доставлено одно фото, обработка провайдером оплачивается один раз.',
  },
  {
    id: 'vk-generate-photo-error',
    title: 'Ошибки генерации и загрузки',
    steps: [
      'Воспроизведите отказ генератора, затем отдельно отказ VK при загрузке фото.',
      'Сохраните доступность отправки текста.',
    ],
    expected:
      'Оба сбоя дают пояснение. Подтверждение доставки появляется только после фактического ответа с фото.',
  },
  {
    id: 'vk-generate-photo-slide',
    title: 'Изображение внутри PPTX',
    steps: [
      'Отправьте «Пенёк, /презентация 1 Маяки. Нарисуй маяк на втором слайде».',
      'Скачайте файл и откройте его без подключения к сети.',
    ],
    expected: 'На втором слайде виден маяк. В VK один ответ с презентацией.',
  },
  {
    id: 'vk-generate-photo-quota',
    title: 'Общий расход рисунков и иллюстраций',
    steps: [
      'На подмене заполните восемь мест иллюстрациями и два обычными рисунками одного участника.',
      'Проверьте личный и групповой пределы, другой чат и освобождение места спустя 24 часа.',
    ],
    expected:
      'После исчерпания квоты генератор не вызывается. Доступные места считаются отдельно для каждого чата.',
  },
] as const;

export function evaluationImages(
  storage: import('../storage/types').Storage,
  scope: import('../contracts/index').ConnectionScope,
  quotaFilled: boolean,
) {
  const life = lifecycleBackend(storage);
  let draws = 0;
  if (quotaFilled)
    life.transaction(scope, (db) => {
      const insert = db.prepare(
        "INSERT INTO image_generation_attempts(chat_id,generation,user_id,ordinal,held_at,attempted_at,state) VALUES(?,?,?,?,?,?,'ready')",
      );
      for (let i = 0; i < 10; i++)
        insert.run(scope.chatId, scope.generation, 'vk:41', i, Date.now(), Date.now());
    });
  return {
    generation: imageGeneration(
      storage,
      async () => {
        draws++;
        return {
          kind: 'ready',
          photo: {
            mediaType: 'image/png',
            base64:
              'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aNcQAAAAASUVORK5CYII=',
          },
        };
      },
      () => true,
    ),
    counts: () =>
      life.transaction(scope, (db) => ({
        draws,
        imageCharges:
          Number(
            db
              .prepare(
                'SELECT count(*) FROM image_generation_attempts WHERE chat_id=? AND generation=? AND attempted_at IS NOT NULL',
              )
              .pluck()
              .get(scope.chatId, scope.generation),
          ) - (quotaFilled ? 10 : 0),
        documentCharges: Number(
          db
            .prepare(
              'SELECT count(*) FROM document_processing_quota WHERE chat_id=? AND generation=? AND started_at IS NOT NULL',
            )
            .pluck()
            .get(scope.chatId, scope.generation),
        ),
      })),
  };
}
