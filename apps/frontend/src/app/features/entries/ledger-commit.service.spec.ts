import { TestBed } from "@angular/core/testing";
import { TimeEntry } from "../../../data/domain";
import { EntriesService } from "../../../data/entries.service";
import { TimeStore } from "../../../data/time-store";
import { JiraSyncService } from "./jira-sync.service";
import { LedgerCommitService } from "./ledger-commit.service";

describe("LedgerCommitService (the commit protocol)", () => {
  let order: string[];
  let entries: {
    create: jest.Mock;
    update: jest.Mock;
    updateGroup: jest.Mock;
    deleteGroup: jest.Mock;
    remove: jest.Mock;
    invalidateSyncedGroup: jest.Mock;
  };
  let jiraSync: { guardedDelete: jest.Mock };
  let store: { refresh: jest.Mock };
  let svc: LedgerCommitService;

  const entry: TimeEntry = {
    id: 7,
    description: "d",
    startedAt: "2026-01-01T09:00:00.000",
    duration: 60,
    projectId: null,
    tagIds: [],
    jiraKey: null,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    billed: null,
    billedIncrement: null,
    billedMode: null,
  };

  beforeEach(async () => {
    order = [];
    const track = (name: string) => jest.fn(async () => void order.push(name));
    entries = {
      create: jest.fn(async () => {
        order.push("create");
        return entry;
      }),
      update: track("update"),
      updateGroup: track("updateGroup"),
      deleteGroup: track("deleteGroup"),
      remove: track("remove"),
      invalidateSyncedGroup: track("invalidate"),
    };
    jiraSync = {
      guardedDelete: jest.fn(
        async (ids: number[], perform: () => Promise<void>) => {
          order.push("guard");
          await perform();
          return true;
        },
      ),
    };
    store = {
      refresh: jest.fn(async () => void order.push("refresh")),
    };
    await TestBed.configureTestingModule({
      providers: [
        LedgerCommitService,
        { provide: EntriesService, useValue: entries },
        { provide: JiraSyncService, useValue: jiraSync },
        { provide: TimeStore, useValue: store },
      ],
    }).compileComponents();
    svc = TestBed.inject(LedgerCommitService);
  });

  describe("edit (one entry)", () => {
    it("writes, then refreshes, in that order", async () => {
      await svc.edit(3, { description: "new" });
      expect(entries.update).toHaveBeenCalledWith(3, { description: "new" });
      expect(order).toEqual(["update", "refresh"]);
    });

    it("leaves the billed re-stamp and the invalidation to the write itself", async () => {
      // EntriesService.update re-stamps billed and stamps the old/new groups
      // inside its own transaction; the protocol must not do it twice.
      await svc.edit(3, { duration: 120 });
      expect(entries.invalidateSyncedGroup).not.toHaveBeenCalled();
    });

    it("propagates the failure and leaves the store untouched", async () => {
      entries.update.mockRejectedValueOnce(new Error("db down"));
      await expect(svc.edit(3, { duration: 120 })).rejects.toThrow("db down");
      expect(order).toEqual([]);
      expect(store.refresh).not.toHaveBeenCalled();
    });
  });

  describe("editGroup", () => {
    it("writes, invalidates the group sync, then refreshes", async () => {
      await svc.editGroup([1, 2], { projectId: 4 });
      expect(entries.updateGroup).toHaveBeenCalledWith([1, 2], {
        projectId: 4,
      });
      expect(entries.invalidateSyncedGroup).toHaveBeenCalledWith([1, 2]);
      expect(order).toEqual(["updateGroup", "invalidate", "refresh"]);
    });

    it("invalidates on every identity field the patch carries", async () => {
      for (const patch of [
        { description: "x" },
        { projectId: null },
        { tagIds: [1, 2] },
        { jiraKey: "ABC-1" },
      ]) {
        order.length = 0;
        await svc.editGroup([5], patch);
        expect(entries.invalidateSyncedGroup).toHaveBeenCalledWith([5]);
      }
    });

    it("does not invalidate an empty patch (nothing changed identity)", async () => {
      await svc.editGroup([5], {});
      expect(order).toEqual(["updateGroup", "refresh"]);
    });

    it("propagates the failure and leaves the store untouched", async () => {
      entries.updateGroup.mockRejectedValueOnce(new Error("db down"));
      await expect(svc.editGroup([1, 2], { tagIds: [] })).rejects.toThrow(
        "db down",
      );
      expect(store.refresh).not.toHaveBeenCalled();
      expect(entries.invalidateSyncedGroup).not.toHaveBeenCalled();
    });
  });

  describe("add", () => {
    it("writes, then refreshes, and returns the new entry", async () => {
      const input = {
        description: "d",
        startedAt: entry.startedAt,
        duration: 60,
      };
      await expect(svc.add(input)).resolves.toBe(entry);
      expect(entries.create).toHaveBeenCalledWith(input);
      expect(order).toEqual(["create", "refresh"]);
    });
  });

  describe("remove", () => {
    it("guards the delete, then refreshes once it happened", async () => {
      await expect(svc.remove([3])).resolves.toBe(true);
      expect(order).toEqual(["guard", "remove", "refresh"]);
    });

    it("deletes a single entry with remove() and a set with deleteGroup()", async () => {
      await svc.remove([9]);
      await svc.remove([9, 10]);
      expect(entries.remove).toHaveBeenCalledWith(9);
      expect(entries.deleteGroup).toHaveBeenCalledWith([9, 10]);
    });

    it("cancel means no refresh", async () => {
      jiraSync.guardedDelete.mockImplementationOnce(async () => {
        order.push("guard");
        return false;
      });
      await expect(svc.remove([3])).resolves.toBe(false);
      expect(order).toEqual(["guard"]);
      expect(store.refresh).not.toHaveBeenCalled();
    });

    it("propagates the failure and leaves the store untouched", async () => {
      jiraSync.guardedDelete.mockRejectedValueOnce(new Error("db down"));
      await expect(svc.remove([3])).rejects.toThrow("db down");
      expect(store.refresh).not.toHaveBeenCalled();
    });
  });
});
