# watch-me on the web

The same C++, SCXML and QML as the desktop app, compiled with Qt 6.8 for
WebAssembly and published on GitHub Pages as two pages:

| Page | What it is |
|---|---|
| `index.html` | The landing page: why and how this was built, and the decisions (text in `web/about.md`), with links to the two pages below. |
| `watch.html` | The watch. It behaves like the desktop app: same statechart, same UI, battery inserted at start. |
| `live.html` | The watch plus an editor for `shared/qml/*` and `shared/statechart/layout.json`. Edits apply to the running watch, and its state is kept. |

Both pages load the same `watch-me.wasm`. Only `live.html` starts it with
`--live /live`. This is the web form of the desktop live mode in
[LIVE-EDITING.md](LIVE-EDITING.md), which also explains what can and cannot change live.

![live.html after four edits (badge, LCD colour, ALARM1 from LcdView.mjs, update and out collapsed); the watch is still in alarm1 with its event log](screenshots/web-live.png)

## How the live page works

```
browser                                         watch-me.wasm (one process)
───────                                         ───────────────────────────
files.json + shared/** (published copies)
  │ fetch, overlay edits saved in localStorage
  ▼
CodeMirror editor ──edit──▶ FS.writeFile(/live/qml/X.qml) ─┐
                 └────────▶ Module.watchmeLiveReload() ────┼─▶ LiveReload: content changed?
                                                           │   copy /live/qml → gen-N, new engine,
messages panel ◀── window.watchmeLiveMessage(text) ◀───────┘   new window; old one removed
                                                               statechart, clock, event log: untouched
```

- **Files.** `cmake --build <wasm build> --target site` publishes `shared/qml`,
  `layout.json` and a `files.json` that lists them. The page fetches them, applies
  any edits this browser has saved, and writes them into the app's in-memory file
  system under `/live` before `main()` runs.
- **Applying.** With auto-apply on, an edit is applied 0.5 s after typing stops
  (or press Ctrl/⌘+S). The page rewrites the changed files and calls
  `watchmeLiveReload` (an embind function in `cpp/src/LiveReload.cpp`). The app
  rebuilds the UI in about 0.3–0.8 s in the browser.
- **Errors.** Every Qt message is passed to `window.watchmeLiveMessage`, so they
  appear in the page's messages panel with `shared/qml/File.qml:line` links that
  jump to the line. A broken edit keeps the previous UI. If the saved edits are
  broken when the page loads, no UI appears until a fix is applied.
- **Keeping edits.** Edits stay in this browser (`localStorage`) until *Reset
  file* / *Reset all*. A file marked ● has edits. A file marked ●! was edited, but
  the published file has changed since. *Download patch* gives a
  `watch-me-live.patch` for `git apply` in a checkout of the repository.

## Limits

- **Size.** The first load is about 24 MB of WebAssembly (about 9 MB gzipped), and
  browsers cache it.
- **Imports.** Only QML modules linked into the build can be imported. The build
  links what the shared QML imports (`QtQuick`, `QtQuick.Controls`, `.Layouts`,
  `.Shapes`). A live edit that imports anything else, e.g. `QtQuick.Effects`,
  fails with "module not installed".
- **Behaviour.** `watch.scxml` and the C++ host are compiled in, as on the
  desktop, so they need a new build (LIVE-EDITING.md §4).
- **Desktop-only features** do nothing useful here: sound (no Qt Multimedia in
  the web build), and the event-log export, which writes into the in-memory file
  system.
- **Browsers.** WebAssembly and WebGL 2 are required, which every current desktop
  browser has. It was tested in headless Chrome.

## Building and publishing

```sh
# Qt 6.8.3 for wasm_singlethread + desktop Qt 6.8.3 (host tools), Emscripten 3.1.56
source /path/to/emsdk/emsdk_env.sh
/path/to/Qt/6.8.3/wasm_singlethread/bin/qt-cmake -B build-web -G Ninja \
    -DCMAKE_BUILD_TYPE=Release -DQT_HOST_PATH=/path/to/Qt/6.8.3/gcc_64
cmake --build build-web --target site
python3 -m http.server -d build-web/site 8000      # http://localhost:8000/live.html
```

`.github/workflows/pages.yml` does the same and deploys `build-web/site` to
GitHub Pages. It runs only when started by hand, from any branch: Actions → Pages
→ Run workflow, or `gh workflow run pages.yml --ref <branch>`. Pull requests
only build the site. Turn Pages on
once: **Settings → Pages → Source: GitHub Actions**.

The page sources are in `web/`: `index.html` (renders `about.md`), `watch.html`,
`live.html`, `about-structure.svg`, `watch.js` (starts
Qt), `live.js` (editor), `diff.js` (patch) and `style.css`. They use no build
step. CodeMirror 5 comes from cdnjs, and the editor falls back to a plain text
area if it cannot load.
