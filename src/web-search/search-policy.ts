// 197/7с. Общий режим текстового поиска. По фото действуют отдельные ограничения.
export const filterSearchPersonalData: boolean = false;

export function hasSearchContact(text: string) {
  return /[\w.+-]+@[\w.-]+\.\w{2,}|(?:\+?\d[\s().-]*){10,}|\[(?:id|club)\d+\||(?:^|\s)(?:vk:|id\d{5,})|(?:улица|ул\.|дом)\s+[^,]{1,40},?\s+(?:д\.\s*)?\d/iu.test(
    text,
  );
}

export function hasCredentialMarker(text: string) {
  return /[\p{Cc}\p{Cf}]|ref_|photo-?\d+_|(?:^|[^\p{L}\p{N}])(?:sk[-_]|tvly-|ak_live_|bearer\s)|(?:token|password|secret|ключ|пароль|токен)\s*[:=]/iu.test(
    text,
  );
}

// В адресе страницы дефисы часто разделяют слова заголовка.
// Проверку непрерывного значения с дефисами применяем к запросу и параметрам.
export function hasSearchSecret(text: string) {
  return hasCredentialMarker(text) || /[A-Za-z0-9_=-]{36,}/u.test(text);
}
export function hasPathSecret(path: string) {
  return hasCredentialMarker(path) || /[A-Za-z0-9_]{36,}/u.test(path);
}
