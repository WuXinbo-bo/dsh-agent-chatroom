/** Resize without changing focus, selection, value or the cached draft. */
export function fitGroupComposerField(input: HTMLTextAreaElement) {
  const style = getComputedStyle(input);
  const minimum = Number.parseFloat(style.minHeight) || 32;
  const maximum = Math.max(minimum, Number.parseFloat(style.maxHeight) || 176);
  const border = (Number.parseFloat(style.borderTopWidth) || 0) + (Number.parseFloat(style.borderBottomWidth) || 0);
  input.style.height = '0px';
  const contentHeight = input.scrollHeight + border;
  input.style.height = `${Math.max(minimum, Math.min(maximum, contentHeight))}px`;
  input.style.overflowY = contentHeight > maximum ? 'auto' : 'hidden';
}
