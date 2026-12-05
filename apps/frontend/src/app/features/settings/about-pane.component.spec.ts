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
    await new Promise((resolve) => setTimeout(resolve, 0));
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  afterEach(() => (invoke as jest.Mock).mockReset());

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
});
