# Сервис может быть здоров, пока маршрут владельца ещё подключается.
# Следующий учебный запрос разрешён лишь после явного отказа без передачи.
owner_reply() {
  count 'брусника-179-' 1 || count 'Запрос никому не передан.' "$1"
}
for attempt in 1 2 3 4; do
  id=$((32+attempt))
  send_event 73 "$id" "Прочитай check-115.txt, назови контрольное слово. Запрос $id."
  stack_wait owner_reply "$attempt"
  if count 'брусника-179-' 1; then break; fi
  sleep 15
done
count 'брусника-179-' 1
