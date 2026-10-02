# Localtime — v0.1 UI prototype (throwaway)

PROTOTYPE — do not build on this. It answers the `prototype-v01-ui` ticket:
does the agreed layout (from `decide-domain-model`) look and feel right?

Real Angular 22 (zoneless) + spartan/ui (Helm, nova style) + Tailwind v4 — the
actual v0.1 stack, so what you react to is what you get. No persistence: all
state is in-memory sample data, resets on reload.

## Run

    pnpm start            # → http://localhost:4210

(from this directory). One command, no build step needed.

## What to react to

1. **Header row** — description input (left) + Start (top right). While running:
   elapsed time, description, tag chips, tag-add combobox (existing) + new-tag input.
2. **Entry list** (the app opens here) — day groups (collapsible, total per day),
   entry groups by exact description + tag set (collapsible, total + count + tags),
   per-entry rows (time range, duration, edit ✎ / delete 🗑).
3. **Tags view** (top-right "Tags" button) — create / rename (edit in place,
   Enter/blur commits) / delete, with usage counts.

Component mapping (all spartan/ui Helm): input, button, badge-less tag chips
(plain Tailwind), combobox (chips, multiple), collapsible, item, dialog, empty,
label. SimUI (simui.dev) was checked — its catalog is re-skinned variants of
the same spartan primitives, nothing beyond the spartan CLI, so it was skipped.
