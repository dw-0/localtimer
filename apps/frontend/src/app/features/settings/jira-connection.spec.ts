import { signal } from "@angular/core";
import { TestBed } from "@angular/core/testing";
import { JiraService } from "../../../data/jira.service";
import { AppSettings } from "./app-settings";
import { JiraConnection } from "./jira-connection";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

function user(partial: Record<string, unknown> = {}) {
  return {
    name: "jdoe",
    displayName: "Doe, Jane",
    email: "jane.doe@example.com",
    timeZone: "Europe/Berlin",
    avatarUrl: null,
    ...partial,
  };
}

function jiraStub(partial: Record<string, unknown> = {}) {
  return {
    patStatus: jest.fn().mockResolvedValue({ connected: false, last4: null }),
    connect: jest.fn(),
    getAvatar: jest.fn().mockResolvedValue(null),
    testConnection: jest.fn().mockResolvedValue(user()),
    disconnect: jest.fn().mockResolvedValue(undefined),
    ...partial,
  };
}

/** A JiraConnection over stubs; `loaded` gates the open-time check. */
async function connection(jira: unknown): Promise<JiraConnection> {
  await TestBed.configureTestingModule({
    providers: [
      JiraConnection,
      { provide: JiraService, useValue: jira },
      { provide: AppSettings, useValue: { loaded: signal(true) } },
    ],
  }).compileComponents();
  return TestBed.inject(JiraConnection);
}

describe("JiraConnection", () => {
  afterEach(() => jest.clearAllMocks());

  it("checks the keychain at most once per dialog open", async () => {
    const jira = jiraStub({
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    });
    const conn = await connection(jira);

    conn.check();
    await flush();
    conn.check();
    await flush();

    expect(jira.patStatus).toHaveBeenCalledTimes(1);
    expect(conn.connected()).toBe(true);
    expect(conn.user()?.displayName).toBe("Doe, Jane");
  });

  it("an absent keychain entry leaves the dialog disconnected", async () => {
    const conn = await connection(jiraStub());
    conn.check();
    await flush();
    expect(conn.connected()).toBe(false);
    expect(conn.user()).toBeNull();
  });

  it("a dead network at open keeps the identity fallback instead of erroring", async () => {
    const jira = jiraStub({
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
      testConnection: jest.fn().mockRejectedValue({ kind: "network" }),
    });
    const conn = await connection(jira);
    conn.check();
    await flush();
    await flush();

    expect(conn.connected()).toBe(true);
    expect(conn.user()).toBeNull();
    expect(conn.error()).toBeNull();
  });

  it("stores the user and the fetched avatar on a successful test", async () => {
    const jira = jiraStub({
      connect: jest.fn().mockResolvedValue(user()),
      getAvatar: jest.fn().mockResolvedValue("data:image/png;base64,AA"),
    });
    const conn = await connection(jira);

    conn.setPat(" pat-1234 ");
    await conn.test();

    expect(jira.connect).toHaveBeenCalledWith("pat-1234");
    expect(conn.connected()).toBe(true);
    expect(conn.avatar()).toBe("data:image/png;base64,AA");
    expect(conn.avatarOk()).toBe(true);
    expect(conn.pat()).toBe(""); // never keep the token in the UI
    expect(conn.busy()).toBe(false);
  });

  it("a failed test shows the token-free message and keeps the token", async () => {
    const jira = jiraStub({
      connect: jest.fn().mockRejectedValue({
        kind: "invalidPat",
        message: "Invalid personal access token.",
      }),
    });
    const conn = await connection(jira);

    conn.setPat("wrong-pat");
    await conn.test();

    expect(conn.error()).toBe("Invalid personal access token.");
    expect(conn.pat()).toBe("wrong-pat");
    expect(conn.connected()).toBe(false);
  });

  it("an unstructured rejection falls back to the generic message", async () => {
    const conn = await connection(
      jiraStub({ connect: jest.fn().mockRejectedValue("boom") }),
    );
    conn.setPat("pat-1234");
    await conn.test();
    expect(conn.error()).toBe("Connection failed");
  });

  it("an empty PAT and a running test are both no-ops", async () => {
    const jira = jiraStub();
    const conn = await connection(jira);

    await conn.test();
    expect(jira.connect).not.toHaveBeenCalled();

    conn.setPat("pat-1234");
    const running = conn.test();
    expect(conn.busy()).toBe(true);
    await conn.test();
    expect(jira.connect).toHaveBeenCalledTimes(1);
    await running;
  });

  it("a failed avatar fetch keeps the direct avatarUrl fallback", async () => {
    const jira = jiraStub({
      connect: jest.fn().mockResolvedValue(user({ avatarUrl: "https://x/a" })),
      getAvatar: jest.fn().mockRejectedValue({ kind: "network" }),
    });
    const conn = await connection(jira);
    conn.setPat("pat-1234");
    await conn.test();

    expect(conn.connected()).toBe(true);
    expect(conn.avatar()).toBeNull();
  });

  it("disconnect clears the identity and the avatar", async () => {
    const jira = jiraStub({
      patStatus: jest
        .fn()
        .mockResolvedValue({ connected: true, last4: "7890" }),
    });
    const conn = await connection(jira);
    conn.check();
    await flush();
    await flush();

    conn.disconnect();
    await flush();

    expect(jira.disconnect).toHaveBeenCalled();
    expect(conn.connected()).toBe(false);
    expect(conn.user()).toBeNull();
    expect(conn.avatar()).toBeNull();
  });

  it("the initial circle falls back to J when no identity is known", async () => {
    const conn = await connection(jiraStub());
    expect(conn.initial()).toBe("J");
    conn.user.set(user({ displayName: "  jane doe" }));
    expect(conn.initial()).toBe("J");
  });
});
