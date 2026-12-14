let mode = process.argv[2] === 'start' ? 'ready' : 'starting';
process.on('message', (message) => {
  if (message.fromApplication) {
    process.send(message.fromApplication);
    return;
  }
  if (message.mode) {
    mode = message.mode;
    process.send({ configured: true });
    return;
  }
  if (mode === 'proxy') {
    process.send({ fromSupervisor: message });
    return;
  }
  if (message.request.operation === 'restart') {
    process.send({
      id: message.id,
      reply:
        mode === 'busy' ? { ok: false, error: 'busy' } : { ok: true, value: { prepared: true } },
    });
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
process.on('SIGTERM', () => {
  if (mode !== 'stuck_shutdown') process.exit(0);
});
process.send({ booted: true });
