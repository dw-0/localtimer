# Localtimer — Design Doc

This document describes the app **as shipped**. Update it when features land;
aspirations that are not yet built live in the [Not yet done](#not-yet-done)
section, not inline with the shipped behavior.

**Locked decisions:** the **Ledger** list layout (description-first, identical
entries grouped into one expandable row) and the **Ember** accent (default;
switchable in settings).

## Stack

- Angular 22 (standalone, signals) in an Nx workspace; **Tauri 2** desktop app
  (`apps/backend`, SQLite `app.db` via `tauri-plugin-sql`, one shared migration
  file read by both Rust and the node:sqlite test executor).
- Tailwind v4 (CSS-first); design tokens live in `apps/frontend/src/styles.css`
  (oklch CSS vars, `.dark` on `<html>`).
- **spartan/ui** = `@spartan-ng/brain` (headless) + the workspace Helm in
  `libs/frontend/spartan-ui` (`@spartan-ng/helm/*`). Components in use:
  `hlmBtn`, `hlmInput`, `hlmSelect*`, `hlmCollapsible*`, `hlm-dialog`,
  `hlm-calendar`, `hlm-empty`, sonner toaster.
- Icons: `@ng-icons/lucide` via `provideIcons` / `<ng-icon>`.
- Helper libs: `cva`, `clsx`, `tailwind-merge` (see `hlm-button.ts` for the
  pattern).

## Principles

1. **The running entry is the app.** The timer row is the hero: accent pulse
   dot + live clock, nothing competing.
2. **One column, one screen.** A time tracker is a daily ledger, not a
   dashboard. No card grids, no sidebars.
3. **Quiet chrome, loud numbers.** UI text is muted; times and durations get
   the contrast and the `tabular-nums`.
4. **A small tool.** One primary action (Start, then Stop); everything else
   ghost.

## Brand

- **Name:** `Localtimer` — window title only (with the version: `Localtimer — 0.1.0-beta.1`); the UI itself is unbranded.
- **No logo.** The accent-dot motif is carried by the total toggle's dot
  stepper (header row 1).

## Layout

Full-bleed single column, no max width (see _Not yet done_). Header is a short
elevated block (`border-b`); the ledger fills the rest and scrolls on its own.

**Header row 1** — the **Week/Month total toggle** left (two-dot period
stepper + `Week total: hh:mm:ss`; clicking swaps week/month); **Projects**,
**Tags**, **Settings** ghost buttons right. The Settings cog carries an accent
dot at its top-left when a newer release exists (see [Updates](#updates)).

**Header row 2 — the timer, always the hero:**

- Description input (`h-10`); while running it carries a 2px accent left
  border (the entry is "live"). Enter starts the timer. While focused, past
  (description, project) pairs matching the query drop down as suggestions,
  each showing its project badge + tag chips; choosing one fills description,
  project, and tags.
- **Project picker** (combobox with inline create; "No project" option).
- **Tag picker** — shared with the edit dialogs: colored pills with × to
  remove, a **+** button opens a search popover (click to add, stays open;
  "Create \"x\"" row when the query has no exact match).
- The elapsed clock, large (`text-[1.75rem]`, `tabular-nums`): muted while
  idle, accent with a pulse dot while running.
- Circular Start (accent-filled) / Stop (`bg-destructive`) icon button.

The pickers stay put across start/stop, so the tag row is not a separate
running-only line.

**The ledger** (scrollable, below the header):

- **Days:** one collapsible section per day, **open by default**, newest
  first. The day header is a slim bar: label left ("Today" / "Yesterday" /
  "Wed, Oct 2"), day total right (`1 h 05 min`), chevron.
- **Groups:** inside a day, identical entries (same description + project +
  tag set, order-insensitive tags) collapse into one row: description, then a
  meta line of project badge + tag chips, total duration right
  (`hh:mm:ss`).
  - A group of multiple entries shows a **count box**; the count box toggles
    expansion, the individual entries appear indented below, each repeating
    description + meta + its own duration.
  - Clicking the row opens the **group edit dialog** (multi-entry groups) or
    the **entry edit dialog** (single-entry groups).
  - Hovering a row reveals a **play** button: start the timer with that
    entry's exact description, project, and tags.
- Rows are keyboard-reachable (`role="button"`, arrow/enter handling); the
  expanded entry area is a plain indented list, so the mental model is
  _expand → edit_.
- **Empty state** is `hlmEmpty`, centered, muted.

**The overview** (statistics view, swapped in place by the header's
**Ledger ⇄ Overview** toggle button — no router): three integrated
variants, switched by quiet ghost buttons in each view's toolbar row —
**week grid**, **day view** (day inspector) and **month grid**. The day-local
axis defaults to 06:00–18:00 and widens on the hour when entries run outside
it; the month grid shows total tracked hours per day as a project-colored
stack, and clicking a month day opens that day's view. The selected variant
is remembered in settings. The week grid's toolbar carries a **Report** button
(table icon) that opens the **Report** dialog — same table icon and title in
its header — with a project dropdown (scoping the
report and reducing the tag chips to the tags used on that project's entries;
the choice is persisted too) and a row of toggleable tag chips (no selection =
no filter, "All tags" resets; the selection is persisted in settings and
numbered 1..n in click order) over a ticket × weekday matrix — grouped per
selected tag in selection order with a group header carrying the tag's own
per-day subtotals and total — the selection number stays on the chip only so
it never reads as a ticket count (a ticket with several selected tags repeats
per group), per-day columns with weekend tint, row totals and a per-day totals
footer row. Group header rows carry a muted wash of the tag's own color and
fold their tickets on click (chevron indicator, Enter/Space too; the fold
state persists); header and footer rows share one row height, thin separators
split the day columns and the final "Total" column, and the Total row stays
pinned to the bottom of the table box. Jira keys carry the ledger's
external-link icon and open the ticket in the system browser on click. Weekend
columns are hidden by default and revealed
by a **Show weekends** checkbox (they then join the totals); a small
segmented toggle (clock and hash icons) switches all durations between timer
format and decimal hours (0:30:00 → 0,5h); the active segment gets a soft
accent wash (primary/20) with accent-colored text and the choice persists. The dialog keeps a fixed table height so choosing tags never makes it
jump.

## Projects & tags

- Two parallel reference systems, same shape: colored names, create/rename/
  delete, next palette color assigned on create.
- Management (create/rename/delete) happens in the **Projects** and **Tags**
  dialogs (shared reference-manager dialog); delete is a two-step confirm
  that shows how many entries still use the ref. Entries reference them by
  id, so renames propagate everywhere and deletions leave entries in place,
  project-less/untagged.
- Colors: chip = tag/project-color text on a 15%-alpha tint with a 25%-alpha
  border; the same component (`app-tag-chip`, `app-project-badge`) renders
  everywhere a ref is shown, so colors are identical in the list, the pickers,
  and the dialogs.

## Dialogs

- **Settings** — structured form: theme as a 3-way segmented control
  (System/Light/Dark), accent as a 2×2 grid of named cards (swatch, label,
  check on the active one), and a **Data** section with CSV
  **Export**/**Import**. Theme and accent persist in the `settings` table and
  apply via `data-*` on `<html>`. The nav also carries an **About** pane
  (version, build stamp) and, when an update exists, the accent marker on that
  row — see [Updates](#updates).
- **Projects / Tags** — shared reference manager, one component for both
  kinds (variant B "list + inspector"): left pane = live search box, Create
  row, and the list (dot, name, usage count, two-step delete icon); right
  pane = inspector for the selected row — swatch + palette picker, Rename
  (Save on click or Enter, Esc reverts locally without closing the dialog),
  usage section, and a two-step Delete that shows how many entries use the
  ref. Nothing is committed on blur.
- **Entry edit** — description, start date (calendar, future days disabled),
  start time, end time (or duration — editing one updates the other), project
  picker, tag picker; the end-of-entry ("Today · 12:35") is displayed.
- **Group edit** — description, project, tags, applied to every entry of the
  group.

## Updates

There is **no updater**: an update is a download link and nothing more.
`UpdateService` reads the GitHub releases feed once per launch and, when a
published release is newer than the running build, marks two places — the
Settings cog (accent dot, top-left) and the settings nav's **About** row (small
accent `ArrowUpCircle` at the row's right edge). The **About** pane then shows
an accent-tinted banner: "Version X is available", the publish date, and a
**Download** button opening the release page in the system browser. The
markers stay lit after About is opened; there is no "seen" state.

The feed excludes drafts and takes the newest release **by version**, not by
publish date — `/releases/latest` drops prereleases, and the app ships a beta
track. Version comparison is semver-ish: `0.2.0-beta.10` outranks
`0.2.0-beta.2`, and a release outranks the prerelease of the same number.

## Color

- **No pure `#000`/`#fff`.** Every surface is lifted and tinted: light is warm
  paper (`oklch(0.98 0.002 260)`), dark is graphite (`oklch(0.17 0.005
260)`), layered `background` → `card`/`popover` → `secondary`/`muted` →
  `border`.
- `muted-foreground` clears WCAG AA on `background` in both themes.
- Token set: `background, foreground, card, card-foreground, popover,
popover-foreground, primary, primary-foreground, secondary,
secondary-foreground, muted, muted-foreground, accent, accent-foreground,
destructive, border, input, ring`, plus `chart-*`/`sidebar-*` spartan
  defaults.

**Accents** — functional, not decorative: running clock, Start button, focus
ring, total toggle dots, update markers. Switched via `data-accent` on
`<html>` (persisted like theme); Ember equals the base palette, the others are
`[data-accent=…]` override blocks:

| Key               | Feel                    | dark `--primary`       | light `--primary`      |
| ----------------- | ----------------------- | ---------------------- | ---------------------- |
| `ember` (default) | live, energetic         | `oklch(0.78 0.15 60)`  | `oklch(0.66 0.16 55)`  |
| `moss`            | calm, "good"            | `oklch(0.78 0.14 155)` | `oklch(0.60 0.13 155)` |
| `sky`             | professional            | `oklch(0.75 0.13 245)` | `oklch(0.58 0.14 245)` |
| `slate`           | monochrome escape hatch | `oklch(0.92 0 0)`      | `oklch(0.25 0 0)`      |

`--ring` mirrors `--primary` in every scheme.

## Typography

- **System font stack** (native app; zero load time).
- `tabular-nums` on every time, so a ticking clock doesn't jitter.
- The running/idle clock is the one large display number
  (`text-[1.75rem]` semibold). Day headers and the header total are `text-sm
font-semibold`; everything else is regular, 12–14px.

## Durations & labels

- Every duration renders in **timer format** `hh:mm:ss`
  (`durationHms`); only per-day totals use the summary form `1 h 05 min`
  (`daySummary`).
- Day labels are English-localized: "Today" / "Yesterday" / "Wed, Oct 2".

## Accessibility

- Icon-only buttons carry `aria-label`s (`Start`, `Stop`, count-box toggles,
  play buttons, picker actions).
- Visible focus ring in the accent (`--ring` mirrors `--primary`).
- Start = accent, Stop = `destructive` (red); the pulse dot is a non-text
  affordance paired with the ticking clock.
- The update markers are non-text affordances (dot, icon) paired with the
  banner's sentence in the About pane; the marked nav row keeps its label as
  the accessible name.

## Not yet done

These were the Phase-1 design intents and are deliberately **not** in the
shipped app:

- **`max-w-3xl` content column.** The ledger stretches edge-to-edge on wide
  screens.
- **Quiet idle timer.** The idle elapsed clock is the same size and treatment
  as the running one, minus the accent; the spec called for a small muted
  number so the running state is the only loud thing on screen.
