import { expect, test } from 'vitest';
import { fixture, peer, until } from './helpers/application-response-fixture';
import { mockVoice, submitVoice } from './helpers/recorded-voice';

test.each([41, peer])(
  'голосовое сообщение обрабатывается без условий в чате %i',
  async (destination) => {
    const voice = mockVoice('Пенёк, какая сегодня дата?');
    const app = await fixture({ voice });
    try {
      app.db
        .prepare(
          "UPDATE chat_introductions SET state='unknown',receipt=NULL,delivered_at=NULL WHERE chat_id=?",
        )
        .run(app.scope.chatId);
      const id = submitVoice(app, undefined, '', 41, destination);
      await until(() =>
        expect(app.sends.some((s) => s.peer_id === destination && s.attachments?.length)).toBe(
          true,
        ),
      );
      app.replay(id);
      await app.emptyPoll();
      expect(voice.transcribe).toHaveBeenCalledOnce();
      expect(voice.synthesize).toHaveBeenCalledOnce();
    } finally {
      await app.close();
    }
  },
  15000,
);
