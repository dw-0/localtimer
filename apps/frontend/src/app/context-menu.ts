/**
 * The custom context menu is the app's only one, so the native
 * "Reload Page" / copy-paste menu is swallowed — except inside editable
 * elements, where the platform menu is the user's only copy/paste/undo.
 */
export function suppressNativeContextMenu(e: MouseEvent): void {
  const target = e.target;
  if (
    target instanceof HTMLElement &&
    (target.isContentEditable ||
      target.closest(
        "input, textarea, select, [contenteditable='true'], [contenteditable='']",
      ))
  ) {
    return;
  }
  e.preventDefault();
}
