<!-- release-notes:install:start -->
## Installation

Localtimer is unsigned. That's fine on every platform — macOS just needs one caveat if
you download through a browser.

### macOS — Apple Silicon only

The `…_aarch64.dmg` asset runs on Apple Silicon Macs only; Intel Macs are not supported.

**Why you may see "…is damaged and can't be opened":** browsers mark every downloaded
file with macOS's quarantine flag, and Gatekeeper then refuses the unsigned bundle with
that message. Files downloaded with `curl` never receive the flag, so installing via
curl never shows the dialog.

1. **Quit a running Localtimer first** (Cmd+Q).
2. **Download with curl** (Terminal):

   ```bash
   curl -L -o Localtimer___VERSION___aarch64.dmg \
     https://github.com/dw-0/localtimer/releases/download/v__VERSION__/Localtimer___VERSION___aarch64.dmg
   ```

3. **Install:** open the DMG and drag `Localtimer.app` into *Applications*
   (replace the existing app if asked).
4. **Start it** from *Applications*, or with `open /Applications/Localtimer.app`.
   If older copies of the app exist elsewhere on the Mac (e.g. a dev build), don't use
   Spotlight or the Dock icon — macOS may open the wrong copy.
5. **If you downloaded via a browser** (or copied the app via AirDrop) and macOS
   complains anyway, remove the quarantine flag and start it again:

   ```bash
   xattr -dr com.apple.quarantine /Applications/Localtimer.app
   ```

   That flag is the only thing Gatekeeper checks.

**Updating:** quit the running app, then repeat steps 2–4 for the new version.

### Windows

Per-user NSIS installer, unsigned. SmartScreen may say "Windows protected your PC" →
*More info* → *Run anyway*.

### Linux

`deb`, `rpm` and `AppImage` are unsigned; your package manager may warn — accept.
AppImage: `chmod +x` it before the first run.
<!-- release-notes:install:end -->
