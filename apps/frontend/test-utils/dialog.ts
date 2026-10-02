/** The open dialog's content element (CDK overlay portal in document.body). */
export function dialogRoot(): HTMLElement {
  const el = document.querySelector('[data-slot="dialog-content"]');
  if (!el) throw new Error("dialog is not open");
  return el as HTMLElement;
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
