# Localtimer — Design Spec

Design source of truth for the Localtimer time-tracker UI. The app's tokens live
in `apps/frontend/src/styles.css` (oklch CSS vars, `.dark` on `<html>`); this
document describes the intent.

**Decided and pinned:** the **Ledger** list layout (description-first, identical
entries collapsed into one expandable row) and the **Ember** accent (default;
switchable in settings). No open questions.

## Stack

- Angular 22 (standalone, signals) in an Nx workspace, **Tauri 2 desktop** app.
- Tailwind v4 (CSS-first, no `tailwind.config.js`).
- **spartan/ui** = `@spartan-ng/brain` (headless, via `@spartan-ng/brain/*`) +
  the workspace's local Helm in `libs/frontend/spartan-ui` (imported as
  `@spartan-ng/helm/*`). Components: `hlmBtn`, `hlmInput`, `hlmBadge`,
  `hlmCollapsible*`, `hlm-dialog`, `hlm-combobox*`.
- Icons: `@ng-icons/lucide` via `provideIcons` / `<ng-icon>`.
- Helper libs: `cva`, `clsx`, `tailwind-merge` (see `hlm-button.ts` for the
  pattern).

## Principles

1. **The running entry is the app.** Open it, and the running entry is the
   biggest thing on screen — a live clock in the accent, nothing competing.
2. **One column, one screen.** A time tracker is a daily ledger, not a dashboard.
   No card grids, no sidebars, no empty KPI space.
3. **Quiet chrome, loud numbers.** UI text is muted; times and durations are
   where contrast and weight go.
4. **Localtimer is a small tool.** Every feature must earn its pixels: one
   primary action (Start/Stop), everything else ghost.

## Brand

- **Name:** Localtimer (works fine in Spanish: it is the "local" counter-part to
  Toggl, and it matches the repo name).
- **No logo.** Identity is typographic: a small accent dot + the word
  `Localtimer` in semibold at the top-left of the header.

## Color

### Neutrals — layered, tinted, never pure

- **No pure `#000`/`#fff`.** A near-black background with flat white text is what
  made the current UI feel dead.
- Every surface is lifted and **tinted**, so the background is never dead
  black/white even in monochrome mode.
- **Dark (default):** graphite/charcoal with a faint blue-green tint
  (`oklch(0.16 0.012 250)`), layered: `background` (page) → `card`/`popover`
  (raised) → `secondary`/`muted` (input, hover) → `border` (a visibly lighter
  line, not 10% invisible).
- **Light:** warm paper, not clinical white
  (`oklch(0.97 0.006 85)`), with the same layering.
- `muted-foreground` must clear WCAG AA (4.5:1) on `background` — the old
  0.62-luminance gray on 0.16 did not.
- Full token set (theme-dependent): `background, foreground, card, card-foreground,
  popover, popover-foreground, primary, primary-foreground, secondary,
  secondary-foreground, muted, muted-foreground, accent, accent-foreground,
  destructive, destructive-foreground, border, input, ring, focus`.

### Accent — Ember, with four switchable schemes

- The accent is **functional, not decorative**: the running clock, the Start
  button, the active focus ring, the wordmark dot, "create" actions.
- **Ember** (amber) is the default — it reads as "live / active" and pops on
  both dark graphite and light paper.
- The **settings dialog offers all four** via an `data-accent` attribute on
  `<html>` (persisted like theme); Ember equals the base `:root` palette, the
  other three are `[data-accent=…]` override blocks in `styles.css`:

| Key | Hue | dark `--primary` | light `--primary` | Feel |
| --- | --- | --- | --- | --- |
| `ember` (default) | amber ~60° | `oklch(0.78 0.15 60)` | `oklch(0.66 0.16 55)` | live, energetic |
| `moss` | green ~155° | `oklch(0.78 0.14 155)` | `oklch(0.60 0.13 155)` | calm, "good" |
| `sky` | blue ~245° | `oklch(0.75 0.13 245)` | `oklch(0.58 0.14 245)` | professional |
| `slate` | neutral | `oklch(0.92 0 0)` | `oklch(0.25 0 0)` | monochrome fallback |

- A near-monochrome `slate` scheme is the accessibility escape hatch (and
  proves the design doesn't depend on the accent).
- All `--ring` mirror `--primary`.

## Typography

- **System font stack** (native app; zero load time, no identity mismatch).
- Real hierarchy — the current UI caps at 14px and has none:

| Role | Size / weight |
| --- | --- |
| Running clock | `text-[1.75rem]` (28px) semibold, `tabular-nums`, accent |
| Idle timer | 14px `tabular-nums` muted |
| List group row | 14px, `font-medium` on the description only |
| Day separator | 12px `font-semibold`, muted |
| Entry rows, meta, counts | 12px `tabular-nums`, muted |

- **`tabular-nums` on every time** so a ticking clock doesn't jitter.
- The only `font-semibold` in the app are: the wordmark, the running clock,
  and the day separators. Everything else stays regular.

## Spacing & Layout

- Content column: **`max-w-3xl` centered**. The header rows and the list share
  this column — an app-wide max-width, not per-component.
- **Header (elevated, `border-b`)** is a short, strong block:
  - **Row 1** — wordmark left (accent dot + `Localtimer`); **Tags** (ghost sm,
    icon + label) and **Settings** (ghost icon-sm) right.
  - **Row 2 — the timer row, always the hero:**
    - *Idle:* description input (grows, `h-10`), muted `tabular-nums` time,
      **accent-filled circular Start**.
    - *Running:* description input with a 2px accent left border (the entry is
      "live"), **pulse dot + live clock in accent**, **red-filled circular
      Stop** (`bg-destructive`) — one warm, one alarm, no ambiguity.
  - **Row 3 (running only):** the running entry's **tag row** — the shared tag
    picker (colored pills + a **+** button that opens the search/create
    popover), on its own line below the description input. Compact and
    left-aligned: with no tags it is just a small + button, not a crowd.
- **List** fills the rest; scrolls on its own; rows are calm until hover.

## UX & Composition

- **Running state** = accent pulse dot, big accent clock, red Stop, and the
  tag row. Nothing else on screen may be louder than the clock.
- **Ledger (the list):**
  - A flat single-column ledger, **description first**. Identical entries
    (same description + same tag set) are **collapsed into one row** — e.g.
    `Refactor billing  [api][backend]  3 × · 6m 57s`; clicking the row expands
    the individual entries (time range + duration), each with a pencil on
    hover; clicking one opens the existing edit dialog.
  - **Description is the first column** — it is the user's own text and the
    primary key of a time ledger; tags are attached metadata, not the headline.
  - **Days:** a slim separator row (label left, day total right) — a divider,
    not a card. The ledger is a continuous stream; day boundaries are labeled
    lines, and nothing collapses a day (that was the old UI's worst
    interaction). Newest day first.
  - Rows are keyboard-reachable buttons; the expanded entry area is a plain
    indented list, so the mental model is *expand → edit*, not "the whole
    group is a button containing buttons".
  - **Tag workflow:** running entry → tag row under the description; a stored
    entry → its edit dialog (the same picker); all-tag management
    (create/rename/delete) → the Tags dialog. No per-row tag editing in the
    list.
- **Tag picker (shared by the running row and the edit dialog):** the selected
  tags render as **colored pills** (tag-color text on a 15%-alpha tint, 25%
  border — the list badge recipe) each with an × to remove; a small outline
  **+** button opens a popover with a search field, the tag list (color dot +
  label, click to add, stays open for multiple adds) and a `Create "x"` row
  when the query has no exact match (creating closes the popover). One
  component, so tag colors are identical in every place tags are touched.
- **List order:** newest day first; within a day, latest total descending.
- **Empty states** use `hlmEmpty`, centered, muted — not a wall of dashes.
- **One primary action per screen** (Start, then Stop). Settings/Tags are
  ghost, bottom-right of the header.
- **Dark mode** = `.dark` on `<html>` (system by default, override persisted
  in settings), exactly the existing mechanism. Accent = `data-accent` on
  `<html>`, same mechanism, persisted the same way.

## Components

- **Buttons** follow existing `hlmBtn` sizes/variants; the timer uses circular
  icon buttons (`size-10 rounded-full`): accent-filled Start,
  `bg-destructive` Stop.
- **Inputs:** `hlmInput` `h-10`, rounded, on the `input` token; the running
  description input carries the accent left border.
- **Tags (list & pills):** small 12px pill badge, 1px border, `color + 26` (15% alpha)
  background, `color + 40` border, tag-color text, `max-w-[10rem] truncate`.
- **Tag row (header, running):** the shared tag picker — colored pills with ×
  plus a **+** button that opens the search/create popover. No permanently
  visible tag input.
- **Dialogs** (`hlm-dialog`): Settings (rounding + theme + accent swatches),
  Tags manager, Entry edit — unchanged except Settings gains the accent row.
- **Collapsible** (`hlmCollapsible*`): group rows only. Chevron rotates
  right→down; content is an indented plain list.

## Accessibility

- Icon-only buttons carry `aria-label`s: `Start`, `Stop`, `Settings`.
- Focus: visible `ring-2` in the accent (mirrors `--primary`).
- Contrast: muted text ≥ 4.5:1 on background in both themes; group meta is
  small *and* muted, so it sits below the description in both size and weight.
- Semantic states: start = accent, stop = `destructive` (red), the running
  pulse dot is a non-text affordance paired with the ticking clock.

## Icons

- `lucide` via `@ng-icons` (already installed): `lucidePlay`, `lucideSquare`,
  `lucideTags`, `lucideSettings`, `lucideChevronDown`, `lucidePencil`,
  `lucideX`. Consistent stroke weight across the app.
