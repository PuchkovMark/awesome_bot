export const reminderTextLimit = 500;
export function reminderLength(text: string) {
  return Array.from(text.trim()).length;
}
