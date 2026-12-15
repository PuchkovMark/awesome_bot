import { request, type IncomingMessage } from 'node:http';
import { join } from 'node:path';
import { expect, vi } from 'vitest';
import { createVkApi } from '../../src/channels/vk/api';
import { runGateway } from '../../src/gateway/service';
import { storageFixture } from './storage-fixture';
import { vkPollPages, pollMessage } from './vk-poll-pages';

type Row = Record<string, unknown>;
function call(socketPath: string, path: string, method: string, body?: unknown, token?: string) {
  return new Promise<Row>((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path,
        method,
        agent: false,
        headers: { 'x-bridge-version': '1', ...(token && { 'x-bridge': token }) },
      },
      (res) => {
        const chunks: Buffer[] = [];
        res.on('error', reject);
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ statusCode: res.statusCode, ...JSON.parse(Buffer.concat(chunks).toString()) }),
        );
      },
    );
    req.on('error', reject);
    req.end(body !== undefined ? JSON.stringify(body) : undefined);
  });
}
export async function controlsStand(
  runtime: object,
  buttons = true,
  edit = true,
  personalMedia = false,
) {
  const files = storageFixture(),
    personal = storageFixture();
  const stop = new AbortController();
  const bridgeSocket = join(files.directory, 'private.sock');
  const operatorSocket = join(files.directory, 'operator.sock');
  const transport = vkPollPages();
  const sent: Row[] = [];
  const edits: Row[] = [];
  const rows = new Map<number, Row>();
  const uploads: string[] = [];
  let cmid = 100;
  let dropReply = false,
    failUpload = '',
    dropAttachment = false;
  const submitted: number[] = [];
  const api = {
    ...createVkApi(314, async (method, params, guard) => {
      expect(guard?.isCurrent?.()).not.toBe(false);
      if (method === 'docs.getMessagesUploadServer')
        return { upload_url: 'https://upload.userapi.com/voice' };
      if (method === 'docs.save')
        return {
          type: 'audio_message',
          audio_message: { id: 92, owner_id: -314, link_ogg: 'https://audio.userapi.com/voice' },
        };
      if (method === 'messages.getHistory') return { items: sent };
      if (method === 'messages.getByConversationMessageId')
        return { items: [rows.get(Number(params.conversation_message_ids))].filter(Boolean) };
      if (method === 'messages.edit') {
        const row = rows.get(Number(params.cmid))!;
        row.text = params.message;
        edits.push({ ...row });
        return 1;
      }
      if (method !== 'messages.send') throw Error('unexpected');
      const attachments = String(params.attachment ?? '')
        .split(',')
        .filter(Boolean)
        .map((ref) => {
          const type = ref.startsWith('audio_message')
            ? 'audio_message'
            : ref.startsWith('photo')
              ? 'photo'
              : 'doc';
          return { type, [type]: { id: Number(ref.split('_').at(-1)), owner_id: -314 } };
        });
      const copy = {
        peer_id: Number(params.peer_ids),
        conversation_message_id: ++cmid,
        from_id: -314,
        date: Math.floor(Date.now() / 1000),
        out: 1,
        random_id: params.random_id,
        text: params.message,
        keyboard: params.keyboard,
        ...(params.forward && {
          reply_message: {
            conversation_message_id: JSON.parse(String(params.forward)).conversation_message_ids[0],
          },
        }),
        attachments,
      };
      submitted.push(Number(params.random_id));
      rows.set(cmid, copy);
      sent.push(copy);
      if (dropAttachment && attachments.length) {
        dropAttachment = false;
        throw Error('accepted_but_response_lost');
      }
      return [copy];
    }),
    async uploadReplyPhoto() {
      uploads.push('photo');
      return 'photo-314_91';
    },
    async uploadBridgeDocument(_peer: number, file: { name: string }) {
      uploads.push(file.name);
      if (file.name === failUpload) throw Error('upload_failed');
      return 'doc-314_' + uploads.length;
    },
  };
  const ready = Promise.withResolvers<void>();
  const task = runGateway(
    {
      community: 314,
      owner: 73,
      socket: join(files.directory, 'events.sock'),
      database: files.path,
      operatorSocket,
      bridgeSocket,
      personal: personalMedia ? ['privateVoice', 'privatePhoto'] : [],
      media: async (url, options) => {
        if (String(url) !== 'https://upload.userapi.com/voice' || options?.method !== 'POST')
          throw Error('unexpected_media');
        uploads.push('voice');
        return Response.json({ file: 'voice' });
      },
      actions: edit ? ['buttons', 'edit'] : ['buttons'],
      api,
      transport: transport.transport,
      status(connected) {
        if (connected) ready.resolve();
      },
    },
    stop.signal,
  );
  await Promise.race([ready.promise, task]);
  let watcher: IncomingMessage | undefined;
  const token = await new Promise<string>((resolve, reject) => {
    const req = request(
      {
        socketPath: bridgeSocket,
        path: '/watch',
        agent: false,
        headers: { 'x-bridge-version': '1', 'x-bridge-controls': '1' },
      },
      (res) => {
        watcher = res;
        res.on('error', () => {});
        res.once('data', (c) => resolve(c.toString().trim()));
      },
    );
    req.once('error', reject);
    req.end();
  });
  const bridge = async (path: string, method: string, body?: unknown) => {
    const result = await call(bridgeSocket, path, method, body, token);
    if (dropReply && path.startsWith('/reply/') && result.delivered) {
      dropReply = false;
      throw Error('ack_lost');
    }
    return result;
  };
  const operator = (operation: string) => call(operatorSocket, '/v1/call', 'POST', { operation });
  const plugin = new URL('../../ops/openclaw/private-bridge/', import.meta.url);
  const { turnProcessor } = await import(new URL('turn.mjs', plugin).href);
  const { mobileProcessor } = await import(new URL('mobile.mjs', plugin).href);
  const turns = turnProcessor(personal.directory, personal.directory, runtime);
  const mobile = mobileProcessor(turns, stop.signal);
  function send(text: string, reply?: Row, forward = false) {
    const evt = pollMessage(73, ++cmid, text, 73);
    if (reply) Object.assign(evt.object.message, { reply_message: reply });
    if (forward) Object.assign(evt.object.message, { fwd_messages: [{}] });
    rows.set(cmid, evt.object.message);
    transport.add({
      ...evt,
      object: {
        ...evt.object,
        client_info: { inline_keyboard: buttons, button_actions: buttons ? ['callback'] : [] },
      },
    });
    return cmid;
  }
  async function tick() {
    const packet = await bridge('/pulse', 'POST');
    expect(packet.controls).toBe(1);
    mobile.tick(packet, bridge);
    return packet;
  }
  const wait = async (fn: () => unknown, timeout = 4500) => {
    await vi.waitFor(
      async () => {
        await tick();
        expect(fn()).toBeTruthy();
      },
      { timeout, interval: 25 },
    );
  };
  const find = (part: string) => sent.find((row) => String(row.text).includes(part));
  const issued = await operator('operator_link');
  send(String((issued.value as Row).code));
  await wait(() => find('Личка подключена'));
  const click = (row: Row, index: number, eventId: string) => {
    const button = JSON.parse(String(row.keyboard)).buttons.flat()[index - 1];
    transport.add({
      type: 'message_event',
      group_id: 314,
      object: {
        peer_id: 73,
        user_id: 73,
        conversation_message_id: row.conversation_message_id,
        event_id: eventId,
        payload: JSON.parse(button.action.payload),
      },
    });
  };
  return {
    send,
    loseResponse(file: string) {
      failUpload = file;
      dropReply = true;
      dropAttachment = true;
    },
    submitted,
    wait,
    tick,
    bridge,
    pulse: () => bridge('/pulse', 'POST'),
    find,
    click,
    operator,
    sent,
    edits,
    uploads,
    files,
    personal,
    turns,
    async close() {
      stop.abort();
      watcher?.destroy();
      await mobile.close();
      turns.close();
      await task;
      files.cleanup();
      personal.cleanup();
    },
  };
}
