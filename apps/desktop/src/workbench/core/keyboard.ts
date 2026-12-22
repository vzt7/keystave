/** WebKit may clear isComposing on the final keydown while still reporting IME key 229. */
export function isImeKey(event: KeyboardEvent): boolean {
  return event.isComposing || event.keyCode === 229;
}
