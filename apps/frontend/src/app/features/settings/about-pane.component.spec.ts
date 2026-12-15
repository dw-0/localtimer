import { TestBed } from "@angular/core/testing";
import { invoke } from "@tauri-apps/api/core";
import { AboutPane } from "./about-pane.component";

jest.mock("@tauri-apps/api/core", () => ({ invoke: jest.fn() }));

describe("AboutPane", () => {
  async function renderPane(meta: Record<string, unknown>) {
    (invoke as jest.Mock).mockImplementation((cmd: string) =>
      cmd === "app_meta"
        ? Promise.resolve(meta)
        : Promise.reject(new Error(cmd)),
    );
    await TestBed.configureTestingModule({
      imports: [AboutPane],
    }).compileComponents();
    const fixture = TestBed.createComponent(AboutPane);
    fixture.detectChanges();
    // Async settles land in microtasks between macrotasks: invoke (the build
    // stamp), then the presence probes. Round each into a render.
    for (let i = 0; i < 2; i++) {
      await new Promise((resolve) => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => (invoke as jest.Mock).mockReset());

  beforeEach(() => {
    // The presence probe answers via fetch; default is "exists on GitHub".
    global.fetch = jest
      .fn()
      .mockResolvedValue({ ok: true }) as unknown as typeof fetch;
  });

  it("shows version, build, build date and commit", async () => {
    const el = await renderPane({
      version: "1.1.0-beta.1",
      build: "142",
      build_date: "2026-07-15",
      commit: "a1b2c3d4e5f6",
    });
    expect(el.textContent).toContain("About Localtimer");
    expect(el.textContent).toContain("1.1.0-beta.1");
    expect(el.textContent).toContain("beta");
    expect(el.textContent).toContain("#142");
    expect(el.textContent).toContain("2026-07-15");
    expect(el.textContent).toContain("a1b2c3d");
  });

  it("shows no pre-release badge for a plain release version", async () => {
    const el = await renderPane({
      version: "1.0.0",
      build: null,
      build_date: null,
      commit: null,
    });
    expect(el.textContent).toContain("1.0.0");
    expect(el.textContent).not.toContain("beta");
    expect(el.textContent).not.toContain("#null");
  });

  it("links the version, the commit and the repo out to GitHub", async () => {
    const el = await renderPane({
      version: "1.1.0-beta.1",
      build: null,
      build_date: null,
      commit: "a1b2c3d4e5f6",
    });
    expect(
      el.querySelector('[aria-label="Open GitHub release: 1.1.0-beta.1"]'),
    ).toBeTruthy();
    expect(
      el.querySelector('[aria-label="Open commit a1b2c3d on GitHub"]'),
    ).toBeTruthy();
    expect(
      el.querySelector(
        '[aria-label="Open the Localtimer repository on GitHub"]',
      ),
    ).toBeTruthy();
  });

  it("hides the link icons while GitHub does not know the target", async () => {
    (global.fetch as jest.Mock).mockResolvedValue({ ok: false });
    const el = await renderPane({
      version: "1.1.0-beta.1",
      build: null,
      build_date: null,
      commit: "a1b2c3d4e5f6",
    });
    expect(el.querySelector('[aria-label^="Open GitHub release:"]')).toBeNull();
    expect(el.querySelector('[aria-label^="Open commit "]')).toBeNull();
    // The repo row is not probed — the repo itself always exists.
    expect(
      el.querySelector(
        '[aria-label="Open the Localtimer repository on GitHub"]',
      ),
    ).toBeTruthy();
  });

  it("builds GitHub URLs for the release tag and the commit", () => {
    (invoke as jest.Mock).mockResolvedValue({
      version: "1.0.0",
      build: null,
      build_date: null,
      commit: null,
    });
    TestBed.configureTestingModule({ imports: [AboutPane] });
    const pane = TestBed.createComponent(AboutPane).componentInstance;
    expect(pane.releaseUrl("1.1.0-beta.1")).toBe(
      "https://github.com/dw-0/localtimer/releases/tag/v1.1.0-beta.1",
    );
    expect(pane.commitUrl("a1b2c3d4e5f6")).toBe(
      "https://github.com/dw-0/localtimer/commit/a1b2c3d4e5f6",
    );
    expect(pane.repoUrl).toBe("https://github.com/dw-0/localtimer");
  });
});
