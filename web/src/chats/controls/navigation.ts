export function hasControlDraft() {
  return !!document.querySelector('[data-unsaved="true"]');
}

export function canLeaveControls() {
  return !hasControlDraft() || window.confirm('Отбросить несохранённые правки?');
}
