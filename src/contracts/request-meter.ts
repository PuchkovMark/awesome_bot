// Внутренняя оценка одного задания. В транспортный JSON попадают только
// явно выбранные поля из prepareRequest.
export const requestMeter = Symbol('requestMeter');
// Перед отправкой проверяется текущее состояние того же задания.
export const requestCurrent = Symbol('requestCurrent');
// Однократное подтверждение отправки после всех асинхронных проверок.
export const requestDispatch = Symbol('requestDispatch');
