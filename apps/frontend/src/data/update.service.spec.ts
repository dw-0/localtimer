import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { AppMetaService } from "./app-meta.service";
import { UpdateService, isNewer } from "./update.service";

/** `isNewer` is the whole decision; everything else is plumbing around it. */
describe("isNewer", () => {
  it("reads a newer minor over an older prerelease", () => {
    expect(isNewer("0.2.0", "0.1.0-beta.2")).toBe(true);
  });

  it("takes a release over the prerelease of the same number", () => {
    expect(isNewer("0.1.0", "0.1.0-beta.2")).toBe(true);
    expect(isNewer("0.1.0-beta.2", "0.1.0")).toBe(false);
  });

  it("orders prerelease builds numerically, not alphabetically", () => {
    expect(isNewer("0.2.0-beta.10", "0.2.0-beta.2")).toBe(true);
    expect(isNewer("0.2.0-beta.2", "0.2.0-beta.10")).toBe(false);
  });

  it("treats an equal version as no update", () => {
    expect(isNewer("0.1.0-beta.2", "0.1.0-beta.2")).toBe(false);
  });

  it("fills in missing components as zero", () => {
    expect(isNewer("1.0", "1.0.0")).toBe(false);
    expect(isNewer("1.0.1", "1.0")).toBe(true);
  });

  it("ignores junk components", () => {
    expect(isNewer("0.1.0", "0.1.x")).toBe(false);
  });
});

function release(tag: string, draft = false) {
  return {
    tag_name: tag,
    html_url: `https://github.com/dw-0/localtimer/releases/tag/${tag}`,
    published_at: "2026-05-01T00:00:00Z",
    draft,
  };
}

/** The check is fire-and-forget, so the flush lets its promise chain settle. */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

async function service(
  currentVersion: string,
  response: { ok: boolean; body?: unknown },
): Promise<UpdateService> {
  global.fetch = jest.fn().mockResolvedValue({
    ok: response.ok,
    json: async () => response.body ?? [],
  }) as unknown as typeof fetch;
  TestBed.configureTestingModule({
    providers: [
      UpdateService,
      {
        provide: AppMetaService,
        useValue: { version: signal(currentVersion) },
      },
    ],
  });
  const updates = TestBed.inject(UpdateService);
  await flush();
  return updates;
}

describe("UpdateService", () => {
  it("offers a newer release than the running build", async () => {
    const updates = await service("0.1.0-beta.2", {
      ok: true,
      body: [release("v0.1.0-beta.3")],
    });
    expect(updates.update()?.version).toBe("0.1.0-beta.3");
  });

  it("picks the newest release, not merely the first one listed", async () => {
    const updates = await service("0.1.0-beta.2", {
      ok: true,
      body: [release("v0.1.0-beta.3"), release("v0.2.0")],
    });
    expect(updates.update()?.version).toBe("0.2.0");
  });

  it("ignores drafts", async () => {
    const updates = await service("0.1.0-beta.2", {
      ok: true,
      body: [release("v9.9.9", true), release("v0.1.0-beta.3")],
    });
    expect(updates.update()?.version).toBe("0.1.0-beta.3");
  });

  it("stays quiet while the running build is the newest one", async () => {
    const updates = await service("9.9.9", {
      ok: true,
      body: [release("v0.2.0")],
    });
    expect(updates.update()).toBeNull();
  });

  it("stays quiet until the running version is known", async () => {
    const updates = await service("", { ok: true, body: [release("v0.2.0")] });
    expect(updates.update()).toBeNull();
  });

  it("stays quiet when the feed cannot be read", async () => {
    const updates = await service("0.1.0-beta.2", { ok: false });
    expect(updates.update()).toBeNull();
  });
});
