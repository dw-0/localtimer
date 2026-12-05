import { EntryGroup, TimeEntry } from "../../../data/domain";
import { LedgerViewState } from "./ledger-view-state";

function entry(id: number, jiraKey: string | null = null): TimeEntry {
  return {
    id,
    description: "focus",
    startedAt: "2026-01-01T09:00:00.000+01:00",
    duration: 60,
    projectId: null,
    tagIds: [],
    jiraKey,
    jiraIssueKey: null,
    jiraWorklogId: null,
    jiraIssueId: null,
    jiraSyncedAt: null,
    updatedAt: null,
    billed: null,
    billedIncrement: null,
    billedMode: null,
  };
}

function group(key: string, ...entries: TimeEntry[]): EntryGroup {
  return {
    key,
    description: entries[0].description,
    projectId: entries[0].projectId,
    tagIds: [...entries[0].tagIds].sort((a, b) => a - b),
    entries,
    totalSeconds: entries.reduce((s, e) => s + e.duration, 0),
  };
}

describe("LedgerViewState (the Ledger's view state)", () => {
  let v: LedgerViewState;

  beforeEach(() => {
    v = new LedgerViewState();
  });

  describe("group expansion", () => {
    it("starts every group collapsed", () => {
      expect(v.isGroupOpen("day\u0000k")).toBe(false);
    });

    it("toggle flips a group's expansion", () => {
      v.toggleGroup("g");
      expect(v.isGroupOpen("g")).toBe(true);
      v.toggleGroup("g");
      expect(v.isGroupOpen("g")).toBe(false);
    });

    it("one group's toggle leaves the others collapsed", () => {
      v.toggleGroup("a");
      expect(v.isGroupOpen("b")).toBe(false);
    });
  });

  describe("day expansion", () => {
    it("starts every day open", () => {
      expect(v.isDayOpen("2026-01-01")).toBe(true);
      expect(v.isDayOpen("2026-01-02")).toBe(true);
    });

    it("setDayOpen collapses and re-opens one day, leaving the others", () => {
      v.setDayOpen("2026-01-01", false);
      expect(v.isDayOpen("2026-01-01")).toBe(false);
      expect(v.isDayOpen("2026-01-02")).toBe(true);
      v.setDayOpen("2026-01-01", true);
      expect(v.isDayOpen("2026-01-01")).toBe(true);
    });

    it("collapseAll closes exactly the days it is given", () => {
      v.collapseAll(["2026-01-01", "2026-01-02"]);
      expect(v.isDayOpen("2026-01-01")).toBe(false);
      expect(v.isDayOpen("2026-01-02")).toBe(false);
      expect(v.isDayOpen("2026-01-03")).toBe(true); // a day it knows nothing about
    });

    it("expandAll opens exactly the days it is given", () => {
      v.collapseAll(["2026-01-01"]);
      v.expandAll(["2026-01-01", "2026-01-02"]);
      expect(v.isDayOpen("2026-01-01")).toBe(true);
      expect(v.isDayOpen("2026-01-02")).toBe(true);
    });

    it("collapsing the days keeps the groups' own expansion", () => {
      v.toggleGroup("g");
      v.collapseAll(["2026-01-01"]);
      expect(v.isGroupOpen("g")).toBe(true);
    });
  });

  describe("entry context menu targeting", () => {
    it("remembers the entry and highlights its row", () => {
      const e = entry(3);
      v.openEntryMenu(e);
      expect(v.contextMenuEntry()).toBe(e);
      expect(v.contextMenuActiveKey()).toBe(3);
      expect(v.contextMenuGroup()).toBeNull();
    });

    it("excludes the group while an entry menu is up", () => {
      v.openGroupMenu(group("g", entry(1)));
      v.openEntryMenu(entry(2));
      expect(v.contextMenuGroup()).toBeNull();
      expect(v.contextMenuEntry()?.id).toBe(2);
    });

    it("aims the project/tag menus at that entry alone", () => {
      const e = { ...entry(2), projectId: 9, tagIds: [4, 5] };
      v.openEntryMenu(e);
      expect(v.refTarget()).toEqual({ ids: [2], projectId: 9, tagIds: [4, 5] });
    });

    it("disarms a delete armed on a previous menu", () => {
      v.clickDelete();
      v.openEntryMenu(entry(2));
      expect(v.confirmDelete()).toBe(false);
    });
  });

  describe("group context menu targeting", () => {
    it("remembers the group, highlights its row and drops the entry", () => {
      const g = group("k", entry(1), entry(2));
      v.openEntryMenu(entry(3));
      v.openGroupMenu(g);
      expect(v.contextMenuGroup()).toBe(g);
      expect(v.contextMenuEntry()).toBeNull();
      expect(v.contextMenuActiveKey()).toBe("k");
    });

    it("aims the project/tag menus at every entry of the group", () => {
      const g = group("k", entry(1), entry(2));
      v.openGroupMenu(g);
      expect(v.refTarget()).toEqual({
        ids: [1, 2],
        projectId: null,
        tagIds: [],
      });
    });

    it("reports the group's Jira key for the menu item's enabled state", () => {
      expect(v.groupMenuHasJiraKey()).toBe(false); // no menu open
      v.openGroupMenu(group("k", entry(1, "ABC-1")));
      expect(v.groupMenuHasJiraKey()).toBe(true);
      v.openGroupMenu(group("k", entry(1, "")));
      expect(v.groupMenuHasJiraKey()).toBe(false);
    });

    it("closing drops only the row highlight, not the menu's target", () => {
      const g = group("k", entry(1));
      v.openGroupMenu(g);
      v.closeContextMenu();
      expect(v.contextMenuActiveKey()).toBeNull();
      expect(v.contextMenuGroup()).toBe(g);
    });
  });

  describe("the entry menu's Jira key", () => {
    it("is false with no menu open, true with a key, false with an empty key", () => {
      expect(v.menuEntryHasJiraKey()).toBe(false);
      v.openEntryMenu(entry(1, "ABC-1"));
      expect(v.menuEntryHasJiraKey()).toBe(true);
      v.openEntryMenu(entry(1, ""));
      expect(v.menuEntryHasJiraKey()).toBe(false);
    });
  });

  describe("the project/tag menus' target", () => {
    it("is empty with no target: no checkmarks, no assignment", () => {
      expect(v.menuProjectId()).toBeNull();
      expect(v.menuTagIds()).toEqual([]);
    });

    it("openRefMenu feeds the checkmarks", () => {
      v.openRefMenu({ ids: [1], projectId: 7, tagIds: [3] });
      expect(v.menuProjectId()).toBe(7);
      expect(v.menuTagIds()).toEqual([3]);
    });
  });

  describe("inline editors", () => {
    it("the description/key anchor: one at a time, cleared on end", () => {
      v.startInlineEdit("d:g:k");
      expect(v.inlineEditAnchor()).toBe("d:g:k");
      v.startInlineEdit("k:e:4"); // replacing the anchor moves the editor
      expect(v.inlineEditAnchor()).toBe("k:e:4");
      v.endInlineEdit();
      expect(v.inlineEditAnchor()).toBeNull();
    });

    it("the time editor: open on one entry, closed by end", () => {
      expect(v.timeEditId()).toBeNull();
      v.startTimeEdit(4);
      expect(v.timeEditId()).toBe(4);
      v.endTimeEdit();
      expect(v.timeEditId()).toBeNull();
    });

    it("the time editor and the description anchor are independent", () => {
      v.startTimeEdit(4);
      v.startInlineEdit("d:e:4");
      expect(v.timeEditId()).toBe(4);
      expect(v.inlineEditAnchor()).toBe("d:e:4");
    });
  });

  describe("two-step delete", () => {
    it("the first click only arms", () => {
      expect(v.clickDelete()).toBe(false);
      expect(v.confirmDelete()).toBe(true);
    });

    it("the second click confirms while the delete is in flight", () => {
      v.clickDelete();
      expect(v.clickDelete()).toBe(true);
      expect(v.confirmDelete()).toBe(true); // still armed while in flight
    });

    it("a third click while in flight is ignored, so nothing re-arms", () => {
      v.clickDelete();
      v.clickDelete();
      expect(v.clickDelete()).toBe(false);
      expect(v.confirmDelete()).toBe(true);
    });

    it("settling disarms, so a failure can be retried", () => {
      v.clickDelete();
      v.clickDelete();
      v.endDelete();
      expect(v.confirmDelete()).toBe(false);
      expect(v.clickDelete()).toBe(false); // armed again from scratch
    });
  });

  describe("back to top", () => {
    it("stays hidden at and below the threshold", () => {
      v.trackScroll(LedgerViewState.BACK_TO_TOP_AT);
      expect(v.showBackToTop()).toBe(false);
      v.trackScroll(0);
      expect(v.showBackToTop()).toBe(false);
    });

    it("appears past the threshold and hides again back at the top", () => {
      v.trackScroll(LedgerViewState.BACK_TO_TOP_AT + 1);
      expect(v.showBackToTop()).toBe(true);
      v.trackScroll(0);
      expect(v.showBackToTop()).toBe(false);
    });
  });
});
