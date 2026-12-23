import type { ConnectionScope } from '../../contracts';
import type { PersonaReplies } from '../../contracts/persona-reply';
import type { WelcomePublication } from '../../storage/greeting-store';

// Имена, шаблон администратора и список вопросов подставляются только после
// повторной проверки состава беседы. В запрос автора они не входят.
const fields = '{сведения}';

export async function welcomeOpening(
  compose: PersonaReplies,
  kind: WelcomePublication,
  scope: ConnectionScope,
  window: number,
  signal: AbortSignal,
  active: () => boolean,
  context?: 'returning' | 'group',
) {
  const reply = await compose({
    kind,
    scope,
    chatId: scope.chatId,
    signal,
    current: active,
    ...(context && { context }),
    key: [kind, window, context].join(':'),
    text: fields,
  });
  if (
    reply?.origin !== 'model' ||
    reply.chatId !== scope.chatId ||
    !reply.current() ||
    !reply.text.endsWith(fields)
  )
    return;
  const opening = reply.text.slice(0, -fields.length).trim();
  if (opening) return { opening, current: reply.current };
}
