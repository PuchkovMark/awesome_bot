import type { ConnectionScope } from '../contracts';
import { lifecycleBackend } from './lifecycle-store';
import { versionBackend } from './version-registry';

export function personaWordings(storage: object) {
  const life = lifecycleBackend(storage);
  const versions = versionBackend(storage);
  return {
    persona: (scope: ConnectionScope) =>
      life.transaction(scope, (db) => versions.persona(db, scope)),
    // Сохраняем лишь короткую формулировку с пустым полем. В ней нет
    // исходного плана, напоминания, команд, личных значений или идентификатора VK.
    reserve(scope: ConnectionScope, key: string, readOnly: boolean, now: number) {
      return life.transaction(scope, (db) => {
        const params = [scope.chatId, scope.generation, key] as const;
        const row = db
          .prepare(
            'SELECT wording FROM persona_wordings WHERE chat_id=? AND generation=? AND delivery=? AND expires_at>?',
          )
          .get(...params, now) as { wording: string | null } | undefined;
        if (row)
          return row.wording === null
            ? ({ kind: 'pending' } as const)
            : ({ kind: 'stored', value: row.wording } as const);
        if (readOnly) return { kind: 'missing' } as const;
        db.prepare('DELETE FROM persona_wordings WHERE expires_at<=?').run(now);
        db.prepare(
          'INSERT INTO persona_wordings(chat_id,generation,delivery,expires_at) VALUES(?,?,?,?)',
        ).run(...params, now + 86400000);
        return { kind: 'new' } as const;
      });
    },
    finish(scope: ConnectionScope, key: string, wording?: string) {
      return life.transaction(scope, (db) => {
        const params = [scope.chatId, scope.generation, key] as const;
        const where = ' WHERE chat_id=? AND generation=? AND delivery=? AND wording IS NULL';
        return (
          (wording !== undefined
            ? db.prepare('UPDATE persona_wordings SET wording=?' + where).run(wording, ...params)
            : db.prepare('DELETE FROM persona_wordings' + where).run(...params)
          ).changes === 1
        );
      });
    },
  };
}
