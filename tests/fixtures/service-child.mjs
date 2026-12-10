let mode = 'starting';
process.on('message', (message) => {
  if (message.mode) {
    mode = message.mode;
    process.send({ configured: true });
    return;
  }
  if (message.request.operation === 'status') {
    process.send({
      id: message.id,
      reply: {
        ok: true,
        value: {
          state: mode === 'starting' ? 'starting' : 'running',
          vk: mode === 'starting' ? 'starting' : mode === 'offline' ? 'disconnected' : 'connected',
          queue: { queued: 0, running: 0 },
        },
      },
    });
  }
});
process.send({ booted: true });
