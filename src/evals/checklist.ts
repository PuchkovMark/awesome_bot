import { vkImageGenerationScenarios } from './image-generation';
import { vkDocumentScenarios } from './documents';
import { vkWebSearchScenarios } from './web-search';
import { searchSkillScenarios } from './search-skills';
import type { Scenario } from './types';
import { vkPhotoScenarios, vkVoiceScenarios } from './scenarios';

export function formatVkChecklist(scenarios: readonly Scenario[]): string {
  const lines = [
    '# Ручная оценка в тестовом сообществе VK',
    '',
    'Используйте настройки и ограничения из раздела «Ручная проверка в VK F3.5» в README.',
    'Для каждого повтора запишите идентификатор, ревизию, модель, версию тестового промпта и исходы критериев. Для сценария с персонажем запишите также версию персонажа.',
    'Если состояние или наблюдение недоступно, укажите «не проверен» и причину.',
    '',
  ];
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
    'Соберите обработчик из workers/document-reader и установите VK_DOCUMENTS_ENABLED=1 на тестовом стенде. Используйте синтетические файлы из tests/fixtures/documents.',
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
