import { spawn, execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, lstatSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { prepare } from './installation.mjs';
import { requireAdmission } from './network-admission.mjs';
import { settings } from './settings.mjs';

process.umask(0o077);
const [role, program, ...args] = process.argv.slice(2);
let env;
try {
  requireAdmission(role, process.env);
  env = settings(role, process.env);
} catch (error) {
  console.error(error.message);
  process.exit(1);
}
try {
  const state = prepare(role, env);
  if (!state.ready && role === 'penek') {
    const file = '/run/secrets/initial_prompt';
    const stat = lstatSync(file, { throwIfNoEntry: false });
    if (!stat?.isFile() || !stat.size || stat.uid !== process.getuid() || stat.mode & 0o077) {
      console.error('penek — проверьте PENEK_PROMPT_FILE (закрытый текстовый файл).');
      process.exit(1);
    }
    execFileSync(process.execPath, ['dist/app/cli.js', 'init-prompt', file], {
      env,
      stdio: 'inherit',
    });
  }
  if (!state.ready && role === 'openclaw') {
    const root = env.OPENCLAW_STATE_DIR;
    const backup = join(root, 'openclaw.json');
    if (!existsSync(backup)) copyFileSync(env.OPENCLAW_CONFIG_PATH, backup);
    if (!existsSync(join(root, 'state/openclaw.sqlite')))
      writeFileSync(join(root, '.first-start'), 'true');
  }
  if (role === 'openclaw')
    execFileSync(process.execPath, ['/app/verify-config.mjs'], { env, stdio: 'inherit' });
  const child = spawn(program, args, { stdio: 'inherit', env });
  for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
  // Лишь первый запуск ждёт появления штатной схемы. Прерванную подготовку
  // продолжаем, сохраняя каталог и его идентификатор.
  if (!state.ready) {
    const checking = setInterval(() => {
      try {
        if (state.complete()) clearInterval(checking);
      } catch {
        clearInterval(checking);
        console.error(role + ' — ошибка проверки нового хранилища.');
        process.exitCode = 1;
        child.kill();
      }
    }, 500);
    checking.unref();
  }
  child.on('error', () => {
    console.error(role + ' — ошибка запуска.');
    process.exitCode = 1;
  });
  child.on('exit', (code, signal) => {
    process.exitCode ||= code ?? (signal === 'SIGTERM' ? 0 : 1);
  });
} catch {
  console.error(role + ' — проверьте комплект данных, права и завершение восстановления.');
  process.exitCode = 1;
}
