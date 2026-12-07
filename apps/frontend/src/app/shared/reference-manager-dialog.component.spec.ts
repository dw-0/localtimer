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
import {
  REFERENCE_MANAGER_DESCRIPTION_ID,
  ReferenceManagerDialog,
} from "./reference-manager-dialog.component";

const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

const KINDS = [
  {
    kind: "tags" as const,
    title: "Tags",
    placeholder: "New tag",
    noun: "tag",
    duplicateMsg: "A tag with that label already exists.",
    items: () =>
      (
        TestBed.inject(TimeStore) as unknown as {
          tags(): readonly { id: number; name: string; color: string }[];
        }
      ).tags(),
    itemNames: async (exec: NodeSqliteExecutor) =>
      (
        await exec.select<{ label: string }>(
          "SELECT label FROM tags ORDER BY id",
        )
      ).map((r) => r.label),
    itemColor: async (exec: NodeSqliteExecutor) =>
      (
        await exec.select<{ color: string }>(
          "SELECT color FROM tags ORDER BY id LIMIT 1",
        )
      )[0]?.color ?? null,
  },
  {
    kind: "projects" as const,
    title: "Projects",
    placeholder: "New project",
    noun: "project",
    duplicateMsg: "A project with that name already exists.",
    items: () =>
      (
        TestBed.inject(TimeStore) as unknown as {
          projects(): readonly { id: number; name: string; color: string }[];
        }
      ).projects(),
    itemNames: async (exec: NodeSqliteExecutor) =>
      (
        await exec.select<{ name: string }>(
          "SELECT name FROM projects ORDER BY id",
        )
      ).map((r) => r.name),
    itemColor: async (exec: NodeSqliteExecutor) =>
      (
        await exec.select<{ color: string }>(
          "SELECT color FROM projects ORDER BY id LIMIT 1",
        )
      )[0]?.color ?? null,
  },
];

/** Inspector row is a real button, so it carries an accessible name. */
function selectRow(name: string): void {
  const row = dialogRoot().querySelector(
    `[aria-label="Select ${name}"]`,
  ) as HTMLButtonElement | null;
  row?.click();
}

/** The inspector's rename input — next to the save button. */
function renameInput(): HTMLInputElement {
  const save = dialogRoot().querySelector(
    '[aria-label="Save name"]',
  ) as HTMLButtonElement;
  const row = save.closest("div") as HTMLElement;
  return row.querySelector("input") as HTMLInputElement;
}

function press(el: Element, key: string): void {
  el.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true }));
}

describe("ReferenceManagerDialog", () => {
  for (const cfg of KINDS) {
    describe(`(${cfg.kind})`, () => {
      let exec: NodeSqliteExecutor;
      let dialog: HlmDialogService;

      const open = async () => {
        await dialog.open(ReferenceManagerDialog, {
          context: { kind: cfg.kind },
          ariaDescribedBy: REFERENCE_MANAGER_DESCRIPTION_ID,
        });
        await flush();
      };

      const create = async (name: string) => {
        const input = dialogInput(cfg.placeholder);
        input.value = name;
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        dialogButton("Create").click();
        await flush();
        await flush();
      };

      beforeEach(async () => {
        exec = new NodeSqliteExecutor();

        await TestBed.configureTestingModule({
          imports: [ReferenceManagerDialog],
          providers: [{ provide: EXECUTOR, useValue: exec }],
        }).compileComponents();

        dialog = TestBed.inject(HlmDialogService);
        await open();
      });

      it("opens with the kind's wording and an empty state, no selection", async () => {
        const dlg = dialogRoot();
        expect(dlg.textContent).toContain(cfg.title);
        expect(dlg.textContent).toContain(
          "Select one to edit its name, color, or delete it.",
        );
        expect(dlg.textContent).toContain(`No ${cfg.noun}s yet`);
        expect(dlg.querySelector('[aria-label="Save name"]')).toBeNull();
      });

      it("creates items and flags duplicate names", async () => {
        await create("Work");
        expect(await cfg.itemNames(exec)).toEqual(["Work"]);
        const dlg = dialogRoot();
        expect(dlg.textContent).toContain("Work");
        expect(dlg.textContent).not.toContain(`No ${cfg.noun}s yet`);

        const input = dialogInput(cfg.placeholder);
        input.value = "Work";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        dialogButton("Create").click();
        await flush();
        await flush();
        expect(dlg.textContent).toContain(cfg.duplicateMsg);
        expect(await cfg.itemNames(exec)).toEqual(["Work"]); // still one item
      });

      it("filters the list by the search box", async () => {
        await create("Alpha");
        await create("Beta");
        await create("Alpha Prime");

        const search = dialogInput("Search");
        search.value = "alpha";
        search.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();

        const rows = [
          ...dialogRoot().querySelectorAll('button[aria-label^="Select "]'),
        ];
        expect(rows.length).toBe(2);
        expect(rows.map((r) => r.textContent)).toEqual([
          expect.stringContaining("Alpha"),
          expect.stringContaining("Alpha Prime"),
        ]);
      });

      it("selecting a row shows it in the inspector; changing selection resets state", async () => {
        await create("One");
        await create("Two");
        const dlg = dialogRoot();

        expect(
          dlg.querySelector('button[aria-label^="Select "].bg-accent'),
        ).toBeNull();
        expect(dlg.textContent).not.toContain("Used in");

        selectRow("One");
        await flush();
        const row = dlg.querySelector(
          '[aria-label="Select One"]',
        ) as HTMLElement;
        expect(row.classList.contains("bg-accent")).toBe(true);
        expect(renameInput().value).toBe("One");
        expect(dlg.textContent).toContain("Used in"); // usage section for the selected item

        selectRow("Two");
        await flush();
        const row2 = dlg.querySelector(
          '[aria-label="Select Two"]',
        ) as HTMLElement;
        expect(row2.classList.contains("bg-accent")).toBe(true);
        expect(renameInput().value).toBe("Two"); // rename field follows the selection
      });

      it("renames via save/Enter, never on blur; Esc reverts to the current name", async () => {
        await create("Old");
        selectRow("Old");
        await flush();

        const input = renameInput();
        expect(input.value).toBe("Old"); // pre-filled with the selected name

        input.value = "New";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        input.dispatchEvent(new Event("blur")); // blur must NOT commit
        await flush();
        await flush();
        expect(await cfg.itemNames(exec)).toEqual(["Old"]);

        const save = dialogRoot().querySelector(
          '[aria-label="Save name"]',
        ) as HTMLButtonElement;
        save.click();
        await flush();
        await flush();
        expect(await cfg.itemNames(exec)).toEqual(["New"]);

        // Second rename via Enter, then Esc to revert.
        selectRow("New");
        await flush();
        const again = renameInput();
        again.value = "Final";
        again.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        press(again, "Enter");
        await flush();
        await flush();
        expect(await cfg.itemNames(exec)).toEqual(["Final"]);
        expect(dialogRoot().textContent).toContain("Final");

        // Esc reverts: rename to something, press Esc, name is unchanged.
        const input3 = renameInput();
        input3.value = "Temp";
        input3.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        press(input3, "Escape");
        await flush();
        expect(input3.value).toBe("Final"); // field reverts to the current name
        expect(await cfg.itemNames(exec)).toEqual(["Final"]); // no write happened
      });

      it("Esc in the rename field reverts locally without closing the dialog", async () => {
        await create("Old");
        selectRow("Old");
        await flush();
        const input = renameInput();
        input.value = "New";
        input.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        (
          dialogRoot().querySelector(
            '[aria-label="Save name"]',
          ) as HTMLButtonElement
        ).click();
        await flush();
        await flush();
        expect(await cfg.itemNames(exec)).toEqual(["New"]);

        const again = renameInput();
        again.value = "Whatever";
        again.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        press(again, "Escape");
        await flush();
        expect(again.value).toBe("New");
        expect(await cfg.itemNames(exec)).toEqual(["New"]);
        expect(
          document.querySelector('[data-slot="dialog-content"]'),
        ).not.toBeNull(); // Esc must not close the dialog

        again.value = "Final";
        again.dispatchEvent(new Event("input", { bubbles: true }));
        await flush();
        press(again, "Enter");
        await flush();
        await flush();
        expect(await cfg.itemNames(exec)).toEqual(["Final"]); // Enter still commits after an Esc
      });

      it("changing selection resets the rename field and any pending delete confirm", async () => {
        await create("One");
        await create("Two");
        selectRow("One");
        await flush();
        renameInput().value = "Edited";
        renameInput().dispatchEvent(new Event("input", { bubbles: true }));
        dialogButton(`Delete ${cfg.noun}`).click(); // arm the two-step
        await flush();
        expect(dialogRoot().textContent).toContain("Delete anyway?");

        selectRow("Two");
        await flush();
        expect(renameInput().value).toBe("Two");
        expect(dialogRoot().textContent).not.toContain("Delete anyway?");
      });

      it("changes the selected item's color through the color picker", async () => {
        await create("Colored");
        selectRow("Colored");
        await flush();

        const trigger = dialogRoot().querySelector(
          '[aria-label="Choose color for Colored"]',
        ) as HTMLButtonElement;
        trigger.click();
        for (
          let i = 0;
          i < 10 && !document.querySelector('[aria-label="Select #8b5cf6"]');
          i++
        ) {
          await flush();
        }
        const preset = document.querySelector(
          '[aria-label="Select #8b5cf6"]',
        ) as HTMLButtonElement;
        preset.click();
        await new Promise((r) => setTimeout(r, 450)); // live-commit debounce
        await flush();
        await flush();
        expect((await cfg.itemColor(exec)).toLowerCase()).toBe("#8b5cf6");

        const store = TestBed.inject(TimeStore);
        const items = cfg.kind === "tags" ? store.tags() : store.projects();
        expect(items[0].color.toLowerCase()).toBe("#8b5cf6"); // the store reloaded with the new color
      });

      it("deletes the selected item only after the second click", async () => {
        await create("Doomed");
        selectRow("Doomed");
        await flush();

        dialogButton(`Delete ${cfg.noun}`).click(); // first click arms it
        await flush();
        const dlg = dialogRoot();
        expect(dlg.textContent).toContain("Delete anyway?");
        expect(await cfg.itemNames(exec)).toEqual(["Doomed"]); // still there

        dialogButton("Delete").click();
        await flush();
        await flush();
        expect(await cfg.itemNames(exec)).toEqual([]); // gone
      });
    });
  }

  describe("(tags — rule-created)", () => {
    let exec: NodeSqliteExecutor;
    let dialog: HlmDialogService;

    const flushAll = async () => {
      await flush();
      await flush();
    };

    beforeEach(async () => {
      exec = new NodeSqliteExecutor();
      // rule-created tag: the migration-0011 provenance marker is non-null
      await exec.execute(
        "INSERT INTO tags (label, color, source_field) VALUES (?, ?, ?)",
        ["Backend", "#3b82f6", "customfield_xxxxx"],
      );
      await exec.execute(
        "INSERT INTO tags (label, color, source_field) VALUES (?, ?, ?)",
        ["Manual", "#8b5cf6", null],
      );

      await TestBed.configureTestingModule({
        imports: [ReferenceManagerDialog],
        providers: [{ provide: EXECUTOR, useValue: exec }],
      }).compileComponents();

      dialog = TestBed.inject(HlmDialogService);
      await dialog.open(ReferenceManagerDialog, {
        context: { kind: "tags" },
        ariaDescribedBy: REFERENCE_MANAGER_DESCRIPTION_ID,
      });
      await flushAll();
    });

    const names = async (): Promise<string[]> =>
      (
        await exec.select<{ label: string }>(
          "SELECT label FROM tags ORDER BY id",
        )
      ).map((r) => r.label);

    it("marks rule-created tags in the list, manual tags stay plain", () => {
      const dlg = dialogRoot();
      const marked = [
        ...dlg.querySelectorAll('[title^="Created by Jira rule"]'),
      ];
      expect(marked.length).toBe(1);
      expect(marked[0].getAttribute("title")).toBe(
        "Created by Jira rule (customfield_xxxxx)",
      );
    });

    it("hides rename for a rule-created tag but keeps it for a manual one", async () => {
      selectRow("Backend");
      await flushAll();
      expect(dialogRoot().querySelector('[aria-label="Save name"]')).toBeNull();
      expect(dialogRoot().textContent).toContain("Created by a Jira rule");

      selectRow("Manual");
      await flushAll();
      expect(
        dialogRoot().querySelector('[aria-label="Save name"]'),
      ).not.toBeNull();
    });

    it("still lets the user recolor and delete a rule-created tag", async () => {
      selectRow("Backend");
      await flushAll();

      // color stays editable
      const trigger = dialogRoot().querySelector(
        '[aria-label="Choose color for Backend"]',
      ) as HTMLButtonElement;
      expect(trigger).not.toBeNull();

      // delete keeps the existing two-step warning
      dialogButton("Delete tag").click();
      await flushAll();
      expect(dialogRoot().textContent).toContain("Delete anyway?");
      dialogButton("Delete").click();
      await flushAll();
      expect(await names()).toEqual(["Manual"]);
    });
  });
});
