import { suppressNativeContextMenu } from "./context-menu";

describe("suppressNativeContextMenu", () => {
  function dispatch(target: EventTarget): { prevented: boolean } {
    const event = new MouseEvent("contextmenu", {
      bubbles: true,
      cancelable: true,
    });
    target.dispatchEvent(event);
    return { prevented: event.defaultPrevented };
  }

  function install(): void {
    document.body.innerHTML = `
      <div id="plain"><span>ledger row</span></div>
      <input id="input" />
      <textarea id="textarea"></textarea>
      <div id="editable" contenteditable="true">note</div>
      <div id="wrapper"><input id="nested" /></div>`;
    window.addEventListener("contextmenu", suppressNativeContextMenu);
  }

  function remove(): void {
    window.removeEventListener("contextmenu", suppressNativeContextMenu);
    document.body.innerHTML = "";
  }

  afterEach(remove);

  it("swallows the native menu on plain elements", () => {
    install();
    expect(dispatch(document.getElementById("plain")!)).toEqual({
      prevented: true,
    });
  });

  it("keeps the platform menu (copy/paste/undo) on inputs, textareas and contenteditable elements", () => {
    install();
    expect(dispatch(document.getElementById("input")!)).toEqual({
      prevented: false,
    });
    expect(dispatch(document.getElementById("textarea")!)).toEqual({
      prevented: false,
    });
    expect(dispatch(document.getElementById("editable")!)).toEqual({
      prevented: false,
    });
  });

  it("keeps the platform menu when the target is nested in the editable element", () => {
    install();
    expect(dispatch(document.getElementById("nested")!)).toEqual({
      prevented: false,
    });
  });
});
