import { TestBed } from "@angular/core/testing";
import { HlmDialogService } from "@spartan-ng/helm/dialog";
import {
  dialogButton,
  dialogInput,
  dialogRoot,
} from "../../../test-utils/dialog";
import { NodeSqliteExecutor } from "../../../test-utils/node-sqlite-executor";
import { EXECUTOR } from "../../data/executor";
import { TimeStore } from "../../data/time-store";
import { ReferenceManagerDialog } from "./reference-manager-dialog.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const KINDS = [
  {
    kind: "tags" as const,
    title: "Tags",
    placeholder: "New tag",
    noun: "tag",
    duplicate: "A tag with that label already exists.",
    empty: "No tags yet — create one above.",
    seedUsage: async (exec: NodeSqliteExecutor, label: string) => {
      const t = await exec.select<{ id: number }>(
        "INSERT INTO tags (label, color) VALUES (?, '#3b82f6') RETURNING id",
        [label],
      );
      const r = await exec.select<{ id: number }>(
        "INSERT INTO time_entries (description, started_at, duration) VALUES ('x', '2026-10-02T09:00:00+02:00', 60) RETURNING id",
      );
      await exec.execute(
        "INSERT INTO entry_tags (entry_id, tag_id) VALUES (?, ?)",
        [r[0].id, t[0].id],
      );
    },
    countItems: (exec: NodeSqliteExecutor) =>
      exec.select("SELECT COUNT(*) AS c FROM tags").then((r) => r[0].c),
    countEntries: (exec: NodeSqliteExecutor) =>
      exec.select("SELECT COUNT(*) AS c FROM time_entries").then((r) => r[0].c),
    itemNames: (exec: NodeSqliteExecutor) =>
      exec
        .select<{ label: string }>("SELECT label FROM tags")
        .then((r) => r.map((x) => x.label)),
  },
  {
    kind: "projects" as const,
    title: "Projects",
    placeholder: "New project",
    noun: "project",
    duplicate: "A project with that name already exists.",
    empty: "No projects yet — create one above.",
    seedUsage: async (exec: NodeSqliteExecutor, name: string) => {
      const p = await exec.select<{ id: number }>(
        "INSERT INTO projects (name, color) VALUES (?, '#3b82f6') RETURNING id",
        [name],
      );
      await exec.execute(
        "INSERT INTO time_entries (description, started_at, duration, project_id) VALUES ('x', '2026-10-02T09:00:00+02:00', 60, ?)",
        [p[0].id],
      );
    },
    countItems: (exec: NodeSqliteExecutor) =>
      exec.select("SELECT COUNT(*) AS c FROM projects").then((r) => r[0].c),
    countEntries: (exec: NodeSqliteExecutor) =>
      exec.select("SELECT COUNT(*) AS c FROM time_entries").then((r) => r[0].c),
    itemNames: (exec: NodeSqliteExecutor) =>
      exec
        .select<{ name: string }>("SELECT name FROM projects")
        .then((r) => r.map((x) => x.name)),
  },
];

function clickButton(el: HTMLElement, label: string): void {
  const btn = [...el.querySelectorAll("button")].find(
    (b) =>
      b.getAttribute("aria-label") === label || b.textContent?.trim() === label,
  );
  if (!btn) throw new Error(`button "${label}" not found`);
  btn.click();
}

for (const cfg of KINDS) {
  describe(`ReferenceManagerDialog (${cfg.kind})`, () => {
    let exec: NodeSqliteExecutor;
    let dialog: HlmDialogService;

    beforeEach(async () => {
      exec = new NodeSqliteExecutor();
      await TestBed.configureTestingModule({
        providers: [{ provide: EXECUTOR, useValue: exec }],
      }).compileComponents();
      dialog = TestBed.inject(HlmDialogService);
    });

    async function open(): Promise<HTMLElement> {
      await dialog.open(ReferenceManagerDialog, {
        context: { kind: cfg.kind },
      });
      await flush();
      await flush();
      return dialogRoot();
    }

    it("opens with the kind's wording and an empty state", async () => {
      const dlg = await open();
      expect(dlg.textContent).toContain(cfg.title);
      expect(dlg.textContent).toContain(cfg.empty);
      expect(dialogInput(cfg.placeholder)).toBeTruthy();
    });

    it("creates an item; a duplicate shows the kind's error wording", async () => {
      const dlg = await open();
      const input = dialogInput(cfg.placeholder);
      input.value = "  ACME  ";
      input.dispatchEvent(new Event("input"));
      await flush();
      dialogButton("Create").click();
      await flush();
      await flush();
      expect(await cfg.countItems(exec)).toBe(1);
      expect(dialogRoot().textContent).toContain("ACME");

      const again = dialogInput(cfg.placeholder);
      again.value = "ACME";
      again.dispatchEvent(new Event("input"));
      await flush();
      dialogButton("Create").click();
      await flush();
      expect(await cfg.countItems(exec)).toBe(1);
      expect(dialogRoot().textContent).toContain(cfg.duplicate);
    });

    it("renames in place with focus handoff and propagates the change", async () => {
      await open();
      const first = dialogInput(cfg.placeholder);
      first.value = "Old";
      first.dispatchEvent(new Event("input"));
      await flush();
      dialogButton("Create").click();
      await flush();
      await flush();

      clickButton(dialogRoot(), "Rename Old");
      await flush();
      const renameInput = dialogRoot().querySelector(
        "hlm-item-content input",
      ) as HTMLInputElement;
      expect(renameInput.value).toBe("Old"); // focused pre-filled field
      renameInput.value = "New";
      renameInput.dispatchEvent(new Event("input"));
      renameInput.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
      );
      await flush();
      await flush();

      expect(await cfg.itemNames(exec)).toEqual(["New"]);
    });

    it("deleting confirms with the usage count; entries survive", async () => {
      await cfg.seedUsage(exec, "ACME");
      await open();
      clickButton(dialogRoot(), "Delete ACME");
      await flush();

      const text = dialogRoot().textContent ?? "";
      expect(text).toContain('Delete "ACME"?');
      expect(text).toContain(`1 entry will lose this ${cfg.noun}`);
      expect(await cfg.countItems(exec)).toBe(1);

      dialogButton("Delete").click();
      await flush();
      await flush();

      expect(await cfg.countItems(exec)).toBe(0);
      expect(await cfg.countEntries(exec)).toBe(1); // the entry survives
      const store = TestBed.inject(TimeStore);
      expect(
        cfg.kind === "tags" ? store.tags() : store.projects(),
      ).toHaveLength(0); // the store reloaded with the deletion
    });
  });
}
