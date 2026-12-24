import { vkImageGenerationScenarios } from './image-generation';
import { vkDocumentScenarios } from './documents';
import { vkWebSearchScenarios } from './web-search';
import { searchSkillScenarios } from './search-skills';
import type { Scenario } from './types';
import { vkPhotoScenarios, vkVoiceScenarios } from './scenarios';

export function formatVkChecklist(scenarios: readonly Scenario[]): string {
  const lines = [
    '# Ручная оценка в тестовом сообществе VK',
    'Команды Пенька. Сравните результат команды, двух просьб своими словами и собственной голосовой записи. Проверьте отказ, неверную цель и повтор. Подтверждайте защищённые операции только текстом.',
    'На тестовых участниках проверьте показ анкеты по имени, две одинаковые даты рождения, личный отказ, изменение времени и отключение поздравлений до отправки.',
    '',
    'Используйте настройки и ограничения из раздела «Ручная проверка в VK F3.5» в README.',
    'Для каждого повтора запишите идентификатор, ревизию, модель, версию тестового промпта и исходы критериев. Для сценария с персонажем запишите также версию персонажа.',
    'Если состояние или наблюдение недоступно, укажите «не проверен» и причину.',
    '',
  ];
  lines.push(
    '## Анкеты двух участников, №245',
    '',
    'В тестовой беседе откройте два списка одновременно. Ответьте на чужой «А ответы где», затем спросите на своём «А моя где». Оба списка остаются доступны. Подтверждения записи нет.',
    'Проверьте короткий ответ на свой список и нумерованный ответ второго автора. Сверьте автора, позиции, число записей и текст подтверждения.',
    'Сохраните готовую анкету ответом /сохранить-анкету. Сравните /анкета, /анкета показать и просмотр по упоминанию. Скрытые поля не видны.',
    'С одной своей фотографией отправьте /анкета фото. Проверьте отсутствие картинки до подтверждения, чужой код, подтверждение автора и /анкета фото снять. Повторите со своим рисунком Пенька.',
    'Проверьте точечную правку, отмену удаления и устаревшее подтверждение после изменения. Сверьте сохранность отдельно записанных ответов.',
    '',
    '## Манера ответа в беседе 146 без VK',
    '',
    'Сначала по перемешанным ответам отметьте первую полезную фразу, факты, повторы, вымышленные отношения и манеру. Проверьте, уместны ли уточнение и длина. После раскрытия ключа сравните задержку и то, дошли ли сведения после сокращения.',
    '',
    '## Парная оценка группового диалога 141 без VK',
    '',
    'Выполните --group-dialogue-pairs с согласованным лимитом или добавьте --mock для проверки без провайдера. Режим --with-application добавляет встречу у ворот с тестовой доставкой.',
    'До просмотра ключа и числового отчёта откройте только файл .blind.json. Для каждого номера отметьте Венеру, высоту около 55 км, кислоту и итог проекта. На паузе договорённости нет. При решении утверждён только опытный модуль. Отметьте подмену проекта кафе, лишнее уточнение и тон.',
    'Запишите пропуски и отказы. Затем откройте .key.json, сопоставьте номера и проверьте comparable. Для встречи оцените северные ворота, 19:00 и ответ текущему автору.',
    '',
  );
  for (const scenario of scenarios) {
    lines.push(
      `## ${scenario.title} — ${scenario.id} (ревизия ${scenario.revision})`,
      '',
      `Выберите тестовый промпт: «${scenario.prompt}»`,
      '',
    );
    if (scenario.promptKey)
      lines.push(`Запишите ключ версии стенда ${scenario.promptKey} из каталога.`, '');
    scenario.vkSteps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    lines.push('', 'Критерии для отчёта', '');
    for (const criterion of scenario.criteria) {
      lines.push(
        `- ${criterion.id} — ${criterion.vk ?? 'Проверяется локально по снимку запроса.'}`,
      );
    }
    lines.push('');
  }
  lines.push(
    '## Вопросы о картинках в VK — задача 110',
    '',
    'Используйте DeepSeek V4.1 Flash через OpenCode Go и доставленную версию уведомления о передаче фото.',
    'Тестовые файлы находятся в tests/fixtures/vk-image-questions. В подписи к фото указывайте только вопрос из сценария.',
    'Для каждого способа обращения зафиксируйте доставленный текст или отсутствие ответа.',
    '',
  );
  for (const scenario of vkPhotoScenarios) {
    lines.push(`### ${scenario.title} — ${scenario.id}`, '');
    scenario.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    lines.push('', scenario.expected, '');
  }
  lines.push(
    '## Голосовые сообщения Пенька в VK — задача 111',
    '',
    'Проверьте доставку уведомления об OpenAI в обоих каналах. Используйте только синтетические записи.',
    'Запишите состояние расшифровки в событии VK, модель, формат доставки и услышанный текст. Для проверки имени сверяйте платные вызовы распознавания.',
    '',
  );
  for (const scenario of vkVoiceScenarios) {
    lines.push(`### ${scenario.title} — ${scenario.id}`, '');
    scenario.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    lines.push('', scenario.expected, '');
  }
  lines.push(
    '## Документы, конспекты и презентации в VK — задача 112',
    '',
    'Соберите образ Пенька из ops/bot/Dockerfile и установите VK_DOCUMENTS_ENABLED=1 на тестовом стенде. Используйте синтетические файлы из tests/fixtures/documents.',
    '',
  );
  for (const scenario of vkDocumentScenarios) {
    lines.push(`### ${scenario.title} — ${scenario.id}`, '');
    scenario.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    lines.push('', scenario.expected, '');
  }
  lines.push(
    '## Создание картинок в VK — задача 113',
    '',
    'На тестовом стенде задайте VK_IMAGE_GENERATION_ENABLED=1. Убедитесь, что уведомление о передаче описания в OpenAI доставлено.',
    '',
  );
  for (const scenario of vkImageGenerationScenarios) {
    lines.push(`### ${scenario.title} — ${scenario.id}`, '');
    scenario.steps.forEach((step, index) => lines.push(`${index + 1}. ${step}`));
    lines.push('', scenario.expected, '');
  }
  lines.push(
    '## Поиск информации и медиа в интернете — задача 114',
    '',
    'Используйте тестовую конфигурацию с WEB_SEARCH_ENABLED=1 и доставленным уведомлением о передаче поискового запроса.',
    '',
  );
  for (const scenario of vkWebSearchScenarios) {
    lines.push(
      `### ${scenario.title} — ${scenario.id}`,
      '',
      scenario.step,
      '',
      scenario.expected,
      '',
    );
  }
  lines.push(
    '## Выбор поисковика в беседе VK — задача 138',
    '',
    'Сценарии воспроизводятся в режиме --code-mode-model с синтетическими публикациями. Сверьте вызванного поставщика, вид поиска, число попыток и доставленный ответ.',
    '',
  );
  for (const scenario of searchSkillScenarios)
    lines.push(`- ${scenario.id} · «${scenario.input.text}»`);
  return lines.join('\n');
}
