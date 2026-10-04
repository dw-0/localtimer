import { TestBed } from "@angular/core/testing";
import { ColorPicker } from "./color-picker.component";

describe("ColorPicker", () => {
  function create() {
    const fixture = TestBed.createComponent(ColorPicker);
    return fixture.componentInstance as ColorPicker & {
      open: () => boolean;
      draft: () => string;
    };
  }

  beforeEach(() => {
    jest.useFakeTimers();
    TestBed.configureTestingModule({ imports: [ColorPicker] });
  });

  afterEach(() => {
    jest.useRealTimers();
  });

  it("updates the color live while the picker is open", () => {
    const picker = create();
    picker.onState("open");
    picker.onValue("#123456");
    expect(picker.color()).toBeNull();
    expect(picker.draft()).toBe("#123456");
  });

  it("commits the debounced value after quiet time", () => {
    const picker = create();
    picker.onState("open");
    picker.onValue("#123456");
    expect(picker.color()).toBeNull();
    jest.advanceTimersByTime(400);
    expect(picker.color()).toBe("#123456");
  });

  it("commits immediately when the picker closes", () => {
    const picker = create();
    picker.onState("open");
    picker.onValue("#123456");
    picker.onState("closed");
    expect(picker.color()).toBe("#123456");
  });

  it("does not commit unchanged colors", () => {
    const picker = create();
    picker.color.set("#123456");
    picker.onState("open");
    picker.onState("closed");
    expect(picker.color()).toBe("#123456");
  });
});
