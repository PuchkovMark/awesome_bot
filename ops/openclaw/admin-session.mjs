import { createInterface } from 'node:readline/promises';

async function run() {
  const input = process.stdin;
  const output = process.stdout;
  if (
    !input.isTTY ||
    !output.isTTY ||
    process.getuid?.() !== 20178 ||
    process.getgid?.() !== 20178
  ) {
    console.error('Для входа нужен отдельный терминал пользователя penek-admin.');
    return 1;
  }
  // Одноразовый профиль в памяти. Не читаем файлы, плагины и историю личного агента.
  const prompt = createInterface({ input, output, historySize: 0 });
  const stop = new AbortController();
  const ask = (question) => prompt.question(question, { signal: stop.signal });
  prompt.once('SIGINT', () => stop.abort());
  let session;
  let terminal = false;
  prompt.once('close', () => {
    if (!terminal) stop.abort();
  });
  stop.signal.addEventListener('abort', () => session?.close(), { once: true });
  try {
    console.log('Пенёк. Этот сеанс откроет документы, SQLite, журнал и управление процессом.');
    if (
      (await ask('Введите ВКЛЮЧИТЬ для продолжения или нажмите Enter для отмены. ')) !== 'ВКЛЮЧИТЬ'
    )
      return 0;
    const { connectBotAdmin } = await import(
      new URL('./awesome-bot-mcp/bot-admin.mjs', import.meta.url)
    );
    session = await connectBotAdmin();
    if (stop.signal.aborted) return 1;
    session.onClose(() => stop.abort());
    console.log(JSON.stringify(session.initial.value));
    console.log(session.operations.join(' | ') + ' | exit');
    while (!stop.signal.aborted) {
      const operation = (await ask('Пенёк > ')).trim();
      if (operation === 'exit') return 0;
      if (!session.operations.includes(operation)) {
        console.log('Неизвестная команда.');
        continue;
      }
      const reply = await session.execute(operation);
      if (operation === 'terminal' && reply.ok) {
        terminal = true;
        prompt.close();
        console.log(
          'Консоль Пенька. sqlite3 -readonly -cmd ".timeout 5000" "$DATABASE_PATH" открывает базу. exit завершает сеанс.',
        );
        await session.terminal();
        return 0;
      }
      console.log(JSON.stringify(reply.ok ? reply.value : reply));
    }
    return 1;
  } catch {
    console.error('Сеанс закрыт или Пенёк недоступен. Для входа потребуется новое подтверждение.');
    return 1;
  } finally {
    session?.close();
    prompt.close();
  }
}

process.exitCode = await run();
