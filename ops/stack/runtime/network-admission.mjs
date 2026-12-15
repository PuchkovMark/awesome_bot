import { closeSync, constants, fstatSync, openSync, readFileSync } from 'node:fs';

const target = '/run/stack-admission.json';
const roles = ['gateway', 'penek', 'openclaw', 'cabinet'];
export function bootId() {
  return readFileSync('/proc/sys/kernel/random/boot_id', 'utf8').trim();
}
export function admission(project, prefix, role, boot) {
  if (
    !roles.includes(role) ||
    !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(project ?? '') ||
    !/^[a-z][a-z0-9]{0,9}$/.test(prefix ?? '') ||
    !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(boot)
  )
    throw Error('Неверный идентификатор допуска.');
  return JSON.stringify({ version: 1, project, prefix, role, boot }) + '\n';
}
export function checkMarker(path, expected, admin = false) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.size !== Buffer.byteLength(expected) ||
      (stat.mode & 0o7777) !== 0o444 ||
      (admin && stat.uid !== 0) ||
      readFileSync(fd, 'utf8') !== expected
    )
      throw Error('Некорректная отметка сетевого допуска.');
  } finally {
    closeSync(fd);
  }
}
export function readOnlyBind(mounts) {
  const entries = mounts
    .split('\n')
    .map((row) => row.split(' '))
    .filter((fields) => fields[4] === target);
  return entries.length === 1 && entries[0][5]?.split(',').includes('ro') === true;
}
export function requireAdmission(role, env) {
  try {
    const expected = admission(env.STACK_INSTALLATION_ID, env.STACK_NETWORK_PREFIX, role, bootId());
    if (!readOnlyBind(readFileSync('/proc/self/mountinfo', 'utf8'))) throw Error();
    checkMarker(target, expected);
  } catch {
    throw Error(
      role + ' — нет действительного допуска текущей загрузки. Проверьте сетевую защиту Linux.',
    );
  }
}
