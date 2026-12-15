#!/usr/bin/env bash
# Только отдельный Linux-стенд. Аргументы — проверенный манифест и выведенная администратором модель Compose.
set -euo pipefail
export PATH=/usr/sbin:/usr/bin:/sbin:/bin
unset NODE_OPTIONS NODE_PATH
[[ $EUID == 0 && $# == 2 && -f $1 && -f $2 ]] || {
  echo 'Нужны администратор, манифест установки и JSON конфигурации Compose.' >&2
  exit 2
}
for tool in /usr/bin/node nft ip unshare docker systemctl systemd-analyze flock; do
  command -v "$tool" >/dev/null
done
/usr/bin/node -e 'if (+process.versions.node.split(".")[0] < 26) process.exit(1)' || {
  echo 'Нужен системный /usr/bin/node версии 26 или новее.' >&2
  exit 2
}
src=$(cd "$(dirname "$0")" && pwd)
project=$(/usr/bin/node --input-type=module -e '
  import {readFileSync} from "node:fs";
  const {installation}=await import(process.argv[1]);
  console.log(installation(JSON.parse(readFileSync(process.argv[2],"utf8"))).project)' "$src/installation.mjs" "$1")
lib=/usr/local/lib/penek-network
config=/etc/penek-network
install -d -m 755 "$lib/network" "$lib/runtime" "$config"
exec 9>"/run/penek-network-install.lock"
flock -x 9
install -m 644 "$src"/{installation,operator,policy}.mjs "$lib/network/"
install -m 644 "$src/../runtime/network-admission.mjs" "$lib/runtime/"
systemd-analyze verify "$src/penek-network@.service"
install -m 644 "$src/penek-network@.service" /etc/systemd/system/
systemctl daemon-reload
install -m 600 "$1" "$config/$project.json.pending"
trap 'rm -f -- "$config/$project.json.pending"' EXIT
/usr/bin/node "$lib/network/operator.mjs" update "$project" <"$2"
systemctl enable "penek-network@$project.service"
systemctl is-enabled "penek-network@$project.service" >/dev/null
echo 'После запуска ролей проверьте действующие сети командой verify и выполните пробы стенда.'
