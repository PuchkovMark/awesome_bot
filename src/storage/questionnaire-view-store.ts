import type { ConnectionScope, UserId } from '../contracts/index';
import { lifecycleBackend } from './lifecycle-store';
import { chatKind } from './connection-scope';
import { readDeparture } from './participant-departures';
import { isQuestionnaireMember } from './questionnaire-input';
import { profileAdmitted } from './personal-data-store';
import { questionnaireFields } from './questionnaire-fields';
import type { Storage } from './types';

export function questionnaireViewStore(storage: Storage) {
  const lifecycle = lifecycleBackend(storage);
  function read(
    scope: ConnectionScope,
    delivery: ConnectionScope,
    requester: UserId,
    author: UserId,
    now: number,
  ) {
    if (chatKind(scope) !== 'group') return null;
    const sameGroup = delivery.chatId === scope.chatId && delivery.generation === scope.generation;
    const personal = chatKind(delivery) === 'private' && delivery.chatId === requester;
    if (!sameGroup && !personal) return null;

    return lifecycle.transaction(scope, (db) => {
      lifecycle.assertScope(db, delivery);
      if (
        !db.prepare('SELECT 1 FROM chats WHERE chat_id=? AND enabled=1').get(scope.chatId) ||
        !profileAdmitted(db, scope, author, now) ||
        !isQuestionnaireMember(db, scope, author) ||
        !isQuestionnaireMember(db, scope, requester)
      )
        return null;
      const { attempt, picture, filled, pairs, revisions } = questionnaireFields(
        db,
        scope,
        author,
        now,
        0,
      );
      return {
        attempt,
        picture,
        filled,
        pairs,
        signature: JSON.stringify([
          attempt,
          filled,
          picture,
          readDeparture(db, scope, author)?.revision ?? 0,
          readDeparture(db, scope, requester)?.revision ?? 0,
          revisions,
        ]),
      };
    });
  }
  function load(
    scope: ConnectionScope,
    delivery: ConnectionScope,
    requester: UserId,
    author: UserId,
    signature: string,
    now: number,
  ) {
    return lifecycle.transaction(scope, (db) => {
      const view = read(scope, delivery, requester, author, now);
      if (!view || view.signature !== signature || !view.filled || !view.picture) return;
      const bytes = db
        .prepare(
          'SELECT image FROM questionnaire_pictures WHERE chat_id=? AND generation=? AND user_id=? AND revision=?',
        )
        .pluck()
        .get(scope.chatId, scope.generation, author, view.picture);
      if (Buffer.isBuffer(bytes))
        return { mediaType: 'image/jpeg' as const, base64: bytes.toString('base64') };
    });
  }
  return { read, load };
}
