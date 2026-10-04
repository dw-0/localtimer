import { TestBed } from "@angular/core/testing";
import { NodeSqliteExecutor } from "../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../data/executor";
import { AppComponent } from "./app.component";
import { HomeView } from "./home.component";

function stubMedia(dark: boolean): void {
  const mql = {
    matches: dark,
    media: "(prefers-color-scheme: dark)",
    addEventListener: () => {
      return;
    },
    removeEventListener: () => {
      return;
    },
    dispatchEvent: () => false,
  } as unknown as MediaQueryList;
  window.matchMedia = jest
    .fn()
    .mockReturnValue(mql) as unknown as typeof window.matchMedia;
}

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

describe("AppComponent", () => {
  afterEach(() => {
    document.documentElement.classList.remove("dark");
    jest.restoreAllMocks();
  });

  it("applies the persisted theme on launch", async () => {
    stubMedia(false);
    const exec = new NodeSqliteExecutor();
    await exec.execute(
      "INSERT INTO settings (key, value) VALUES ('theme', 'dark')",
    );
    await TestBed.configureTestingModule({
      imports: [AppComponent],
      providers: [{ provide: EXECUTOR, useValue: exec }],
    }).compileComponents();

    TestBed.createComponent(AppComponent);
    await flush();

    expect(document.documentElement.classList).toContain("dark");
  });
});

describe("HomeView", () => {
  it("renders the timer header skeleton", async () => {
    await TestBed.configureTestingModule({
      imports: [HomeView],
      providers: [{ provide: EXECUTOR, useValue: new NodeSqliteExecutor() }],
    }).compileComponents();

    const fixture = TestBed.createComponent(HomeView);
    fixture.detectChanges();
    const el = fixture.nativeElement as HTMLElement;

    expect(
      el.querySelector('input[placeholder^="What are you working on"]'),
    ).toBeTruthy();
    expect(el.textContent).toContain("Start");
  });
});
