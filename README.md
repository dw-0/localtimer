# Localtime

Local-only time tracker: one timer, tagged entries, grouped history, CSV import/export. No account, no server, no sync.

## Stack

Tauri 2 · Angular 22 (zoneless) · Tailwind CSS v4 · spartan/ui (Helm, nova) · SQLite via `tauri-plugin-sql`.

## Layout

- `apps/frontend` — Angular app (NX project `frontend`)
- `apps/backend` — Tauri shell (Rust; crate `localtime`), hosts the SQLite plugin + schema migrations
- `libs/frontend/spartan-ui` — copied-in spartan/ui Helm components (you own them)
- `.scratch/better-toggl/` — spec + wayfinder map/issues
- `prototype/` — throwaway layout prototype (reference only, do not build on it)

## Develop

```sh
pnpm install
pnpm tauri:dev        # opens the app window (dev server + tauri)
pnpm frontend:web:dev # frontend only
pnpm frontend:test    # jest
pnpm backend:build    # cargo build
```

Spec: [.scratch/better-toggl/spec.md](.scratch/better-toggl/spec.md)
