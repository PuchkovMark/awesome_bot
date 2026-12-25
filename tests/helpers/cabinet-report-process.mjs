const dist = new URL('../../dist/', import.meta.url);
const { openStorage } = await import(new URL('storage/index.js', dist));
const { createAuthorizationService } = await import(new URL('core/authorization/service.js', dist));
const { cabinetOperations, startCabinetSocket } = await import(new URL('app/cabinet-bot.js', dist));

const [, , path, socket, time] = process.argv;
const storage = await openStorage(path);
const ownerId = 'vk:17';
const authorization = await createAuthorizationService({
  store: storage.authorization,
  config: { ownerId, reasonMaxLength: 256, reasonRetentionDays: 30 },
});
const call = cabinetOperations({
  storage,
  ownerId,
  authorization,
  clock: () => Number(time),
  group: (id) => id.startsWith('vk:200000'),
});
const close = await startCabinetSocket(socket, (actor, query, ...rest) => {
  if (query.operation === 'report' || query.operation === 'local_report') process.send('started');
  return call(actor, query, ...rest);
});
process.once('disconnect', async () => {
  await close();
  authorization.dispose();
  await storage.close();
});
process.send('ready');
