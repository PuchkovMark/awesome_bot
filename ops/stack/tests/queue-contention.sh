#!/usr/bin/env bash
# Отдельный проект с тестовым VK. Не использовать файлы или сокеты рабочей установки.
set -euo pipefail
source "$(dirname "$0")/lab.sh"
[[ $project =~ ^penek182-[a-z0-9]{8}$ && -z $(docker compose config --networks) ]]
[[ -s $work/vk-fixture/vk-provider.mjs ]]
mock_service_wording
docker compose up -d --wait --wait-timeout 120 gateway penek
[[ $(docker compose ps -q gateway | wc -l) == 1 ]]
[[ $(docker compose ps -q penek | wc -l) == 1 ]]

# Владелец выдаётся на 30 с и обновляется каждые 10 с. Меняем положение
# начала чтения относительно ближайшего продления. Маркер не выводим.
docker compose exec -T penek node --input-type=module - <<'JS'
import Database from 'better-sqlite3';
import { setTimeout as pause } from 'node:timers/promises';
import assert from 'node:assert/strict';

const db = new Database(process.env.DATABASE_PATH, { readonly: true, fileMustExist: true });
const current = db.prepare('SELECT token, expires_at AS expires FROM queue_lease WHERE singleton=1');
const owner = current.get().token;
assert.ok(owner);
const unchanged = () => {
  const value = current.get();
  assert.ok(value.token === owner, 'Сменился владелец');
  assert.ok(value.expires > Date.now(), 'Истёк срок владения');
  return value.expires;
};
const renewed = async (previous) => {
  for (let i = 0; i < 70; i++) {
    if (unchanged() > previous) return;
    await pause(200);
  }
  throw Error('Владение не продлено');
};
try {
  for (const offset of [1900, 1000, 500, 120, 1400, 1900]) {
    const untilStart = () => unchanged() - Date.now() - 20000 - offset;
    if (untilStart() <= 0) await renewed(unchanged());
    await pause(Math.max(0, untilStart()));
    db.exec('BEGIN');
    const before = unchanged();
    await pause(6300);
    db.exec('ROLLBACK');
    await renewed(before);
    console.log('Чтение 6,3 с завершено, владелец прежний. Сдвиг, мс', offset);
  }
} finally {
  db.close();
}
JS
stack_wait stack_healthy penek
stack_service penek '{"operation":"status"}' | grep -q '"state":"running"'
echo 'Все шесть блокировок пройдены без смены владельца.'
