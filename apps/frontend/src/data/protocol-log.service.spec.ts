import { TestBed } from "@angular/core/testing";
import { invoke } from "@tauri-apps/api/core";
import {
  ProtocolLogService,
  emitLocalProtocolEvent,
  type ProtocolEvent,
} from "./protocol-log.service";

jest.mock("@tauri-apps/api/core", () => ({
  invoke: jest.fn(),
}));

const mockInvoke = invoke as jest.Mock;

async function service(): Promise<ProtocolLogService> {
  await TestBed.configureTestingModule({}).compileComponents();
  return TestBed.inject(ProtocolLogService);
}

const line = (o: Record<string, unknown>): string => JSON.stringify(o);

describe("ProtocolLogService.read (ticket 08)", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it("parses valid JSON Lines and maps snake_case fields to camelCase", async () => {
    mockInvoke.mockResolvedValue(
      [
        line({
          ts: "2026-06-29T10:00:00.000Z",
          event: "worklog.add",
          key: "ACME-1",
          entry_id: "42",
          result: "ok",
          error: null,
          detail: null,
        }),
        line({
          ts: "2026-06-29T10:00:01.000Z",
          event: "issue.validate",
          key: null,
          entry_id: null,
          result: "error",
          error: { kind: "notFound", message: "Issue not found" },
          detail: "validate",
        }),
      ].join("\n"),
    );
    const events = await (await service()).read();
    expect(mockInvoke).toHaveBeenCalledWith("protocol_log_read");
    expect(events).toEqual<ProtocolEvent[]>([
      {
        ts: "2026-06-29T10:00:00.000Z",
        event: "worklog.add",
        key: "ACME-1",
        entryId: "42",
        result: "ok",
        error: null,
        detail: null,
      },
      {
        ts: "2026-06-29T10:00:01.000Z",
        event: "issue.validate",
        key: null,
        entryId: null,
        result: "error",
        error: { kind: "notFound", message: "Issue not found" },
        detail: "validate",
      },
    ]);
  });

  it("skips corrupt lines silently and keeps the valid ones", async () => {
    mockInvoke.mockResolvedValue(
      [
        "not json at all",
        line({ ts: "2026-06-29T10:00:00.000Z", event: "pat.status" }),
        "", // blank line
        "   ", // whitespace-only line
        "[1,2,3]", // valid JSON, but not an event object
        "42", // valid JSON, but not an event object
        line({ ts: "2026-06-29T10:00:01.000Z" }), // no event field
        line({
          ts: "2026-06-29T10:00:02.000Z",
          event: "entry.link_key",
          key: "ACME-2",
          entry_id: "7",
          result: "ok",
        }),
      ].join("\n"),
    );
    const events = await (await service()).read();
    expect(events.map((e) => e.event)).toEqual(["pat.status", "entry.link_key"]);
    // Missing optional fields default to null; result defaults to "ok".
    expect(events[1]).toEqual({
      ts: "2026-06-29T10:00:02.000Z",
      event: "entry.link_key",
      key: "ACME-2",
      entryId: "7",
      result: "ok",
      error: null,
      detail: null,
    });
  });

  it("a missing file (empty string from the backend) is an empty array", async () => {
    mockInvoke.mockResolvedValue("");
    await expect((await service()).read()).resolves.toEqual([]);
  });

  it("a failed invoke degrades to an empty array, never an error", async () => {
    mockInvoke.mockRejectedValue("command not allowed");
    await expect((await service()).read()).resolves.toEqual([]);
  });
});

describe("emitLocalProtocolEvent (ticket 08)", () => {
  beforeEach(() => {
    mockInvoke.mockReset();
    mockInvoke.mockResolvedValue(undefined);
  });

  it("invokes protocol_log_local with event, key, entryId and detail", () => {
    emitLocalProtocolEvent("entry.link_key", {
      key: "acme-1",
      entryId: 42,
      detail: "edited",
    });
    expect(mockInvoke).toHaveBeenCalledWith("protocol_log_local", {
      event: "entry.link_key",
      key: "acme-1",
      // The backend entry_id is a string; numbers are stringified here.
      entryId: "42",
      detail: "edited",
    });
  });

  it("omitted and null fields go as null", () => {
    emitLocalProtocolEvent("sync.run", { detail: "1 logged" });
    expect(mockInvoke).toHaveBeenCalledWith("protocol_log_local", {
      event: "sync.run",
      key: null,
      entryId: null,
      detail: "1 logged",
    });
    emitLocalProtocolEvent("ticket.open_browser", { key: "ACME-1" });
    expect(mockInvoke).toHaveBeenLastCalledWith("protocol_log_local", {
      event: "ticket.open_browser",
      key: "ACME-1",
      entryId: null,
      detail: null,
    });
  });

  it("an invoke rejection does not propagate (fire-and-forget)", async () => {
    mockInvoke.mockRejectedValueOnce(new Error("backend down"));
    expect(() =>
      emitLocalProtocolEvent("entry.unlink_key", { entryId: 1 }),
    ).not.toThrow();
    // Let the swallowed rejection settle: no unhandled rejection, no throw.
    await new Promise((r) => setTimeout(r, 0));
  });

  it("a synchronous invoke throw is contained too", () => {
    mockInvoke.mockImplementationOnce(() => {
      throw new Error("no tauri here");
    });
    expect(() => emitLocalProtocolEvent("sync.run")).not.toThrow();
  });
});