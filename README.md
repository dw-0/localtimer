# Localtimer

### **A time tracker that lives entirely on your machine.**

One timer. Tagged entries. Grouped history. No account, no server, no sync —
your time is a local file, not a subscription.

![The ledger — grouped entries, project badges, and tag chips](docs/ledger.png)

---

## Why it exists

Most time trackers are dashboards wearing a timer's clothes: card grids,
sidebars, cloud sync, and a login wall between you and "start." Localtimer is
the opposite. It's a **daily ledger** — one column, one screen, one primary
action. The running entry is the hero; everything else stays quiet.

- **Local-only.** SQLite on disk. Nothing leaves your machine unless you tell it to.
- **One timer.** Start, then stop. No parallel sessions, no project switching mid-tick.
- **Grouped history.** Identical entries collapse into a single expandable row, so a day reads as a ledger, not a firehose.
- **Your data, portable.** CSV import/export. No lock-in.

## Features

- **The timer** — description, project, and tags up front; a live clock with a pulse dot while running.
- **Projects & tags** — two parallel, color-coded reference systems with create/rename/delete and usage counts.
- **The ledger** — collapsible days (newest first), grouped entries, per-day totals, and a hover-to-replay button that restarts the timer with an entry's exact context.
- **Overview** — week grid, day inspector, and month grid (project-colored hour stacks), switchable in place.
- **Jira sync** — attach a Jira key to entries and log billed time to issues; re-log and day-log flows included.
- **CSV import/export** — bring your history in, take it out.
- **Themes & accents** — system/light/dark, plus four named accents (Ember, Moss, Sky, Slate) that recolor the running state.

## Stack

| Layer         | Tech                                                             |
| ------------- | ---------------------------------------------------------------- |
| Desktop shell | **Tauri 2** (Rust)                                               |
| Frontend      | **Angular 22** — standalone, signals, zoneless                   |
| Styling       | **Tailwind CSS v4** (CSS-first, oklch tokens)                    |
| UI kit        | **spartan/ui** — `@spartan-ng/brain` (headless) + workspace Helm |
| Storage       | **SQLite** via `tauri-plugin-sql`                                |
| Icons         | `@ng-icons/lucide`                                               |
| Workspace     | **Nx**                                                           |

## Layout

```
apps/frontend              Angular app (NX project `frontend`)
apps/backend               Tauri shell (Rust, crate `localtimer`) — hosts SQLite + migrations
libs/frontend/spartan-ui   vendored spartan/ui Helm components (you own them)
migrations/                shared SQL migrations (read by Rust and the node:sqlite test executor)
tools/                    repo scripts (version guardrail, tray icon generation)
```

## Develop

Prereqs: **Node** + **pnpm**, and the **Rust** toolchain (pinned in `rust-toolchain.toml`).

```sh
pnpm install

pnpm tauri:dev          # full app window (dev server + Tauri)
pnpm frontend:web:dev   # frontend only, in the browser
pnpm frontend:test      # jest
pnpm backend:build      # cargo build
pnpm e2e                # playwright
```

### Versioning

The app version lives in **one authoritative place**: `apps/backend/tauri.conf.json`.
It is what the About pane and the window title display, and the other files
(`package.json`, `apps/backend/Cargo.toml`, `Cargo.lock`) carry the same number
for tooling reasons only.

Bump it with the sync script — never by hand:

```sh
pnpm version:write 0.2.0    # writes every source, prints what changed
pnpm version:check          # exits 1 if any source drifted
pnpm version:print          # the current version
```

`pnpm test` runs `version:check` plus `tools/version.test.mjs` first, so a
drifted version fails the suite instead of shipping. If it complains, run the
`version:write` line it prints.

## Design notes

The full design rationale — layout, color tokens, typography, and the
deliberately-not-built list — lives in [`DESIGN.md`](./DESIGN.md).
