#!/usr/bin/env node
const { settings } = await import(new URL('file:///opt/stack/settings.mjs'));
try {
  const env = settings('openclaw', process.env);
  process.execve(
    process.execPath,
    [process.execPath, '/app/openclaw.mjs', ...process.argv.slice(2)],
    env,
  );
} catch {
  console.error('openclaw — проверьте параметры терминала.');
  process.exitCode = 1;
}
