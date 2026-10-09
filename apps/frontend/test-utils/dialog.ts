/** The open dialog's content element (CDK overlay portal in document.body). */
export function dialogRoot(): HTMLElement {
  const el = document.querySelector('[data-slot="dialog-content"]');
  if (!el) throw new Error("dialog is not open");
  return el as HTMLElement;
}

/** The topmost (last-opened) open dialog's content element. */
export function topDialogRoot(): HTMLElement {
  const els = document.querySelectorAll('[data-slot="dialog-content"]');
  const el = els[els.length - 1];
  if (!el) throw new Error("no dialog is open");
  return el as HTMLElement;
}

export function buttonIn(
  dialog: HTMLElement,
  label: string,
): HTMLButtonElement {
  const btn = [...dialog.querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`dialog button "${label}" not found`);
  return btn;
}

export function dialogButton(label: string): HTMLButtonElement {
  const btn = [...dialogRoot().querySelectorAll("button")].find(
    (b) => b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`dialog button "${label}" not found`);
  return btn;
}

export function dialogInput(placeholder: string): HTMLInputElement {
  const el = dialogRoot().querySelector(`input[placeholder="${placeholder}"]`);
  if (!el) throw new Error(`dialog input "${placeholder}" not found`);
  return el as HTMLInputElement;
}
