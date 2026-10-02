import { setupZonelessTestEnv } from "jest-preset-angular/setup-env/zoneless";

// jsdom lacks ResizeObserver; spartan's popover/size plumbing calls it on render
(globalThis as Record<string, unknown>).ResizeObserver ??= class {
  observe() {
    return;
  }
  unobserve() {
    return;
  }
  disconnect() {
    return;
  }
};
// jsdom lacks scrollIntoView; spartan's combobox highlights the selected item
const elProto = Element.prototype as unknown as Record<string, unknown>;
elProto.scrollIntoView ??= () => {
  return;
};
// jsdom lacks matchMedia; AppSettings reads prefers-color-scheme
(globalThis as Record<string, unknown>).matchMedia ??= (query: string) =>
  ({
    matches: false,
    media: query,
    addEventListener: () => {
      return;
    },
    removeEventListener: () => {
      return;
    },
    dispatchEvent: () => false,
  }) as unknown as MediaQueryList;

setupZonelessTestEnv({
  errorOnUnknownElements: true,
  errorOnUnknownProperties: true,
});
