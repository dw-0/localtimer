# Backend (Tauri shell)

## `identifier` in `tauri.conf.json`

The identifier is deliberately the short name `localtimer`, not reverse-DNS. It
keys the single-instance lock and the bundle/app-data identity; "fixing" it to
e.g. `com.localtimer.app` would silently move the app-data directory and break
single-instance detection. The short name is permanent — do not rename it
mid-flight. If this is ever revisited, it needs a release window where the
data-path move is announced.
