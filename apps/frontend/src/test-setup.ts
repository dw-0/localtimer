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
// jsdom's Blob lacks .text(); CSV import reads picked files via file.text()
if (typeof Blob.prototype.text !== "function") {
  Object.defineProperty(Blob.prototype, "text", {
    value(this: Blob) {
      return new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () =>
          resolve(new TextDecoder().decode(reader.result as ArrayBuffer));
        reader.onerror = () =>
          reject(reader.error ?? new Error("File read failed"));
        reader.readAsArrayBuffer(this);
      });
    },
  });
}

setupZonelessTestEnv({
  errorOnUnknownElements: true,
  errorOnUnknownProperties: true,
});
