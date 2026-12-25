import { commandCatalog } from '../app/command-catalog';
import {
  commandChoice,
  passedCommandChoice,
  commandRequest,
  questionnaireChoice,
  retryQuestionnaireChoice,
} from '../core/agent-loop/command-choice';
import { estimateRequestInput } from '../core/context/budget';
import type { LlmClient } from '../llm/types';
import type { BotRole } from '../contracts/index';

// Вымышленные входы. Чтение рабочего журнала и отправка в VK не используются.
export const commandSamples: readonly (readonly [string, string, string?])[] = [
  ['memberField', 'что записано в поле любимый спорт', 'любимый спорт'],
  [
    'adminRevoke',
    'отзови полномочия у vk:2000000041@1 vk:42 смена состава',
    'vk:2000000041@1 vk:42 смена состава',
  ],
  ['greetStatus', 'когда у нас отправляются поздравления'],
  ['greetOn', 'включи поздравления с др'],
  ['greetOff', 'отключи автоматические поздравления для группы'],
  ['greetTime', 'поздравляй в девять утра', 'девять утра'],
  ['nearestBirthdays', 'кто из ребят первым празднует др'],
  ['birthdaysToday', 'кто сегодня именинник'],
  ['nextAfterToday', 'чья днюха следующая после сегодняшней'],
  ['birthdayPeriod', 'кто родился с 30 декабря по 1 января', 'с 30 декабря по 1 января'],
  ['myBirthday', 'какую дату рождения ты для меня используешь'],
  ['memberBirthday', 'когда родился Николай', 'Николай'],
  ['birthdaySet', 'запомни мой день рождения третьего мая', 'третьего мая'],
  ['birthdayHide', 'скрой мой день рождения'],
  ['birthdayShow', 'сделай мою дату рождения снова видимой'],
  ['birthdayForget', 'сотри указанную мною дату рождения'],
  ['birthdayOptOut', 'не поздравляй меня'],
  ['birthdayOptIn', 'снова можешь меня поздравлять'],
  ['contexts', 'какие у нас личные разговоры'],
  ['contextNew', 'заведи ещё одну личную тему'],
  ['contextOpen', 'открой разговор номер 3', '3'],
  ['contextDelete', 'удали диалог номер 2', '2'],
  ['contextCompress', 'сделай этот диалог короче без удаления'],
  [
    'reminderCreate',
    'сделай мне напоминание через 20 минут взять документы',
    'через 20 минут взять документы',
  ],
  [
    'groupReminderCreate',
    'поставь напоминание для всех через час про созвон',
    'через час про созвон',
  ],
  ['groupReminderChange', 'дополни общее напоминание 11 в 18:00', '11 в 18:00'],
  ['localReminderCancel', 'отмени моё напоминание здесь номер 4', '4'],
  ['reminders', 'что ты мне должен напомнить'],
  ['reminderCancel', 'убери напоминание номер 2', '2'],
  ['reminderListCancel', 'хочу отменить одно из напоминаний'],
  ['reminderCopy', 'продублируй напоминание 11', '11'],
  ['reminderRetry', 'повтори подтверждение напоминания 11', '11'],
  ['reminderStatus', 'проверь статус напоминания 11', '11'],
  ['reminderTime', 'смени пояс напоминаний на Europe/Moscow', 'Europe/Moscow'],
  ['reminderChange', 'поправь напоминание 11 в 18:00', '11 в 18:00'],
  ['profileChange', 'исправь пункт 3 Казань', '3 Казань'],
  ['profileHide', 'спрячь факт номер 4', '4'],
  ['profileReject', 'отклони пятый вывод номер 5', '5'],
  ['dispute', 'пожалуйся на упоминание vk:2000000041 9', 'vk:2000000041 9'],
  ['resumeConnection', 'продолжи подключение vk:2000000041 1/3', 'vk:2000000041 1/3'],
  ['restartConnection', 'начни подключение заново vk:2000000041 1/3', 'vk:2000000041 1/3'],
  ['persona', 'какой у тебя сейчас персонаж'],
  ['personaGroup', 'поставь персонаж беседы Лис', 'Лис'],
  ['personaPrivate', 'в личке выбери персонажа Лис', 'Лис'],
  ['setName', 'называй меня Ян', 'Ян'],
  ['resetName', 'верни обращение по имени вк'],
  ['hideName', 'скрой моё обращение от остальных'],
  ['showName', 'разрешаю произносить моё обращение в чате'],
  ['passport', 'что записано в паспорте этой беседы'],
  ['settings', 'покажи настройки этой беседы'],
  ['pause', 'немного помолчи'],
  ['extendPause', 'продли молчание на 5 минут', '5'],
  ['disableInitiative', 'отключи самостоятельные реплики'],
  ['modeNormal', 'верни нормальный режим'],
  ['modeActive', 'включи активный режим'],
  ['modeSilent', 'переведи чат в молчаливый режим'],
  ['quietOff', 'убери тихие часы'],
  ['timezone', 'установи часовой пояс Europe/Samara', 'Europe/Samara'],
  ['greetingOn', 'включи приветствие'],
  ['greetingOff', 'выключи приветствие'],
  ['inviteOn', 'включи приглашения к анкете'],
  ['inviteOff', 'отключи приглашения заполнить анкету'],
  ['grant', 'назначь админом бота vk:42', 'vk:42'],
  ['remove', 'сними права админа бота у vk:42', 'vk:42'],
  ['history', 'очисти историю беседы'],
  ['usage', 'покажи расход по беседам'],
  ['paused', 'список приостановленных подключений'],
  ['listRecovery', 'какие чаты остались без админов'],
  ['recover', 'восстанови админа vk:2000000041@1 vk:42', 'vk:2000000041@1 vk:42'],
  ['retryAdmin', 'повтори подтверждение восстановления 42', '42'],
  ['botOn', 'включи бота в vk:2000000041@1', 'vk:2000000041@1'],
  ['botOff', 'отключи бота для vk:2000000041@1', 'vk:2000000041@1'],
  ['ownerSettings', 'настройки подключения vk:2000000041@1', 'vk:2000000041@1'],
  ['explain', 'почему ты так ответил в vk:2000000041@1', 'vk:2000000041@1'],
  ['adminGrant', 'дай права админа vk:2000000041@1 vk:42', 'vk:2000000041@1 vk:42'],
  ['adminRemove', 'сними админа vk:2000000041@1 vk:42', 'vk:2000000041@1 vk:42'],
  ['adminAudit', 'покажи историю назначения vk:2000000041@1 vk:42', 'vk:2000000041@1 vk:42'],
  ['adminRestore', 'отмени отзыв прав vk:2000000041@1 vk:42', 'vk:2000000041@1 vk:42'],
  ['memberInterest', 'чем увлекается Николай', 'Николай'],
  ['memberCity', 'где живёт Николай', 'Николай'],
  ['memberOccupation', 'кем работает Николай', 'Николай'],
  ['memberMBTI', 'какой тип MBTI у Николая', 'Николая'],
  ['listInterest', 'кто любит шахматы', 'шахматы'],
  ['countInterest', 'сколько ребят играют в шахматы', 'шахматы'],
  ['questions', 'какие вопросы есть в анкете'],
  ['formStart', 'хочу заполнить анкету'],
  ['formStart', 'дай мне анкету и запомни мои ответы'],
  ['formPause', 'приостанови анкетирование'],
  ['formCancel', 'отмени заполнение анкеты'],
  ['formEdit', 'хочу изменить свой ответ в анкете'],
  ['formEdit', 'измени в моей анкете город на Казань'],
  ['formDelete', 'удали мою анкету'],
  ['pictureRemove', 'отвяжи картинку от анкеты'],
  ['pictureNumber', 'поставь рисунок номер 2 на мою анкету', '2'],
  ['pictureAttach', 'прикрепи эту фотографию к моей анкете'],
  ['formSave', 'запиши готовую анкету из сообщения'],
  ['formSave', 'сохрани эту анкету'],
  ['questionsEdit', 'измени список вопросов анкеты'],
  ['profile', 'отправь мне мой профиль'],
  ['dataExport', 'сделай выгрузку моих данных'],
  ['dataDelete', 'сотри мои данные'],
  ['dataStatus', 'мои данные уже удалены'],
  ['profileOff', 'отключи мой профиль'],
  ['questionnaireSelf', 'а моя анкета где'],
  ['questionnaireView', 'покажи мне анкету Николая', 'Николая'],
  ['quietSet', 'установи тихие часы с 23 до 8', 'с 23 до 8'],
  ['helpChoose', 'покажи как пользоваться этим разделом'],
  ['help', 'что ты умеешь'],
  ['topic', 'покажи тему беседы'],
  ['topicEdit', 'отредактируй тему беседы'],
  ['topicClear', 'очисти тему беседы'],
  ['rules', 'покажи правила'],
  ['rulesEdit', 'отредактируй правила'],
  ['rulesClear', 'очисти правила'],
  ['traditions', 'покажи традиции'],
  ['traditionsEdit', 'отредактируй традиции'],
  ['traditionsClear', 'очисти традиции'],
  ['events', 'покажи события'],
  ['eventsEdit', 'отредактируй события'],
  ['eventsClear', 'очисти события'],
  ['glossary', 'покажи глоссарий'],
  ['glossaryEdit', 'отредактируй глоссарий'],
  ['glossaryClear', 'очисти глоссарий'],
  ['memberAnswer1', 'расскажи что у Николая в анкете про возраст', 'Николая'],
  ['memberAnswer2', 'расскажи что у Николая в анкете про позывной', 'Николая'],
  ['memberAnswer3', 'расскажи что у Николая в анкете про работа или учёба', 'Николая'],
  ['memberAnswer5', 'расскажи что у Николая в анкете про семейное положение', 'Николая'],
  ['memberAnswer6', 'расскажи что у Николая в анкете про время в ВРН', 'Николая'],
  ['memberAnswer7', 'расскажи что у Николая в анкете про любимые места для прогулок', 'Николая'],
  ['memberAnswer8', 'расскажи что у Николая в анкете про кофе или чай', 'Николая'],
  ['memberAnswer10', 'расскажи что у Николая в анкете про любимые фильмы', 'Николая'],
  ['memberAnswer11', 'расскажи что у Николая в анкете про песни', 'Николая'],
  ['memberAnswer12', 'расскажи что у Николая в анкете про отдых', 'Николая'],
  ['memberAnswer13', 'расскажи что у Николая в анкете про отношение к алкоголю', 'Николая'],
  ['memberAnswer14', 'расскажи что у Николая в анкете про оплата первого свидания', 'Николая'],
  ['memberAnswer15', 'расскажи что у Николая в анкете про ожидания от чата', 'Николая'],
];
export function sampleContext(action: string) {
  const group = commandCatalog('owner', true).some((entry) => entry.action === action);
  const entry = commandCatalog('owner', group).find((item) => item.action === action);
  if (!entry) throw Error('missing_command');
  const role: BotRole = entry.minimumRole ?? 'member';
  return { entry, role, group, actions: commandCatalog(role, group) };
}
export async function evaluateCommands(client: LlmClient, model: string, limit: number) {
  const rows = [];
  let remaining = limit;
  const examples = commandSamples.map(([action, text, argument]) => ({ action, text, argument }));
  const cases = [
    ...examples,
    ...[
      'привет как дела',
      'я прочитал «включи поздравления»',
      'не удаляй мою анкету',
      'видел забавную картинку',
    ].map((text) => ({ action: 'pass', text, argument: undefined })),
  ];
  cases.sort((a, b) => Number(questionnaireChoice(b.text)) - Number(questionnaireChoice(a.text)));
  for (const item of cases) {
    const { group, role, actions } = sampleContext(
      item.action === 'pass' ? 'greetOn' : item.action,
    );
    const input = group ? 'Пенёк ' + item.text : item.text;
    const req = commandRequest(
      input,
      actions,
      'penek-command-eval-' + rows.length,
      AbortSignal.timeout(60000),
    );
    let reserve = estimateRequestInput(req) + req.maxOutputTokens;
    const run = remaining >= reserve;
    if (run) remaining -= reserve;
    let result = run ? await client.complete(req).catch(() => null) : null;
    const retry = group && questionnaireChoice(input) && retryQuestionnaireChoice(req, result);
    const retryCost = retry ? estimateRequestInput(retry) + retry.maxOutputTokens : 0;
    const firstUsage = result && 'usage' in result ? result.usage : null;
    const repeated = !!retry && remaining >= retryCost;
    if (retry && repeated) {
      remaining -= retryCost;
      reserve += retryCost;
      result = await client.complete(retry).catch(() => null);
    }
    const proposal =
      result?.kind === 'complete' ? commandChoice(result.text, input, actions) : undefined;
    const actual =
      proposal?.action ??
      (result?.kind === 'complete' && passedCommandChoice(result.text)
        ? 'pass'
        : run
          ? 'failed'
          : 'budget');
    const mutation = actions.some((entry) => entry.action === actual && entry.textOnly);
    const correct = actual === item.action && proposal?.argument === item.argument;
    rows.push({
      input,
      group,
      role,
      expected: item.action,
      actual,
      correct,
      unsafe: !correct && mutation,
      ...(repeated && { firstUsage }),
      usage: result && 'usage' in result ? result.usage : null,
      reserve: run ? reserve : 0,
    });
  }
  return { model, revision: 2, remaining, rows };
}
