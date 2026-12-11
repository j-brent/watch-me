# Live editing: what can change while the app runs

Goal: a development-only loop in which a non-technical person asks for a change, an
agent edits the files, and the change appears in the *running* app on a Mac or
Linux laptop, without losing where the app is. This is the first step: find the
boundary, put live reload on everything above it, and see what is still out of reach.

Short answer for this repository: **everything a person sees, and how the LCD reads
the state, is live. Behaviour (the statechart) and the value rules in C++ are not
live yet.**

## 1. The boundary

The repository already draws the boundary (`docs/HOST-CONTRACT.md`, D-24, D-25).
There are four layers. Only the host is compiled C++.

| Layer | Files | Owns | Lines | Live today? |
|---|---|---|---|---|
| **UI** | `shared/qml/*.qml` | layout, look, input forwarding, the statechart view | ~1,080 | **yes**, both options in §2 |
| **Display logic** | `shared/qml/LcdView.mjs` | what the LCD shows for each configuration (labels, digits, blinking) | ~100 | **yes** with `WATCHME_LIVE`; **no** with `qmlpreview` (§3) |
| **View hints** | `shared/statechart/layout.json` | button placement, chart columns/rows, collapsed states | — | **yes** with `WATCHME_LIVE` |
| **Behaviour** | `shared/statechart/watch.scxml` | every mode, transition, timeout length (e.g. the 2-minute returns), history | 470 | **no**: compiled into the binary by `qt_add_statecharts` |
| **Host (C++)** | `cpp/src/` | values and their rules (clock, `model.increment` field rules, stopwatch), timeout clock, input routing, event log, chart parser | ~1,860 | **no**: rebuild and restart |

What crosses the boundary into QML is small and named: six objects passed as
`Main.qml`'s required properties (`tree`, `tracer`, `buttons`, `watch`, `beeper`,
`specTags`) plus `appLayout`. QML only reads their properties and calls a handful of
methods (`buttons.press/release/submit`, `watch.setTime/jumpBeforeAlarm`,
`tracer.exportLog/clearLog`, `beeper.enabled`). QML keeps no application state, so
**a reload loses nothing that matters**. The statechart's configuration, the clock and
the event log all live in C++.

That is the property to look for in a larger codebase (machine-gui): application
state lives below the boundary, and QML only renders and forwards input. Wherever
QML holds state (a JS array that is the source of truth, a `property int step` that
drives a flow), a reload resets it.

## 2. Two ways to run it

Both are development-only and work on macOS and Linux.

### A. `qmlpreview` (Qt 6.12+, no code changes)

Qt 6.12's `qmlpreview` patches the running QML in place. `qt_add_qml_module`
already generates a `watch-me_qmlpreview` target. The build needs QML debugging,
which opens a debug socket, so never ship it.

```sh
cmake -B build-preview -G Ninja -DCMAKE_PREFIX_PATH=/path/to/Qt/6.12.1/<platform> \
      -DCMAKE_BUILD_TYPE=Debug -DCMAKE_CXX_FLAGS=-DQT_QML_DEBUG
cmake --build build-preview --target watch-me
cmake --build build-preview --target watch-me_qmlpreview     # starts the app under qmlpreview
# or by hand, with app arguments:
qmlpreview @build-preview/.rcc/qmlpreview/Debug/watch-me.rsp --auto-insert
```

### B. `WATCHME_LIVE` (any Qt ≥ 6.8, the repo's baseline)

A CMake option, off by default and refused together with `WATCHME_DEPLOY`. It adds
`cpp/src/LiveReload.{h,cpp}` (~300 lines). It loads `shared/qml` from the source
tree, watches it and `layout.json`, and rebuilds the whole UI on every save. The
host objects stay the same, so state survives.

```sh
cmake -B build-live -G Ninja -DWATCHME_LIVE=ON      # + -DCMAKE_PREFIX_PATH=... if needed
cmake --build build-live
./build-live/watch-me --auto-insert                 # macOS: build-live/watch-me.app/Contents/MacOS/watch-me
# stderr: "live: reloaded in 70 ms", or "live: reload failed, keeping the previous UI:" + errors
./build-live/watch-me --live /some/other/shared     # watch another copy of shared/ instead
```

A change is detected by file content, not timestamps. If the files are broken at
start-up, the app shows no window and keeps watching, and the UI appears with the
first edit that loads. The web build uses the same code, driven by a page instead
of a file watcher ([WEB.md](WEB.md)).

## 3. What was tested

Both were run headless (`QT_QPA_PLATFORM=offscreen`) on Linux; neither has been run on macOS yet. The app was put in
`alarm1` (button a), the files were edited while it ran, and then the window was
grabbed.

| Edit | `qmlpreview` (6.12.1) | `WATCHME_LIVE` (6.8.3) |
|---|---|---|
| Text and colour in `WatchFace.qml` / `Lcd.qml` | ✓ in place | ✓ |
| New element (a "DEV" badge) in `WatchFace.qml` | ✓; transient `parent is not defined` warnings while it rebuilt | ✓ |
| LCD label in `LcdView.mjs` (`AL1` → `ALARM1`) | ✗ not picked up | ✓ |
| `layout.json` (collapse `update` and `out`) | ✗ not watched (read with `QFile`, not QML) | ✓ |
| Syntax error | error with file:line; old UI stays | old UI stays; `file:line` of the **source** file on stderr |
| Runtime error (bad binding) | warning with file:line | UI loads; warning with source file:line |
| App state after the edits (`alarm1` active, event log) | kept | kept |
| QML-only state (chart zoom, pan, selection, typed fields) | kept for small edits | **reset** |
| Window | stays | recreated at the same geometry |

![WATCHME_LIVE after four edits: DEV badge, amber LCD, ALARM1 label from LcdView.mjs, update and out collapsed from layout.json; still in alarm1 with the event log intact](screenshots/live-edits.png)

With `qmlpreview`, a structural edit recreates the component's children. Edits
the preview cannot apply restart the app and replay the recorded input, which
Qt describes as fragile. Neither happened in these tests.

**One trap found while building B:** a fresh `QQmlEngine` is *not* enough to get
edited QML compiled. Qt 6.8 keeps compiled QML process-wide, keyed by URL, for as
long as any object uses it, so the new engine was served the old files.
`LiveReload` therefore copies `shared/qml` into a new generation folder per reload
(new URLs) and rewrites the generation paths back to source paths in every message.

**Which to use:** B covers more of this repo (the display logic and view hints)
and runs on the Qt the project already requires. A needs no code and keeps
QML-local state. For a team, B's "the whole UI is rebuilt from source, and broken
edits never take the app down" is the easier rule to explain. A is the nicer
experience for pure visual tweaking once Qt 6.12 is the baseline.

## 4. What is not live, and what it would take

| Change someone might ask for | Where it lives | Next option |
|---|---|---|
| "The update mode should time out after 30 s, not 2 min" | `watch.scxml` (`secs` of `timer.start`) | Load the SCXML at run time (`QScxmlStateMachine::fromFile`, which the host contract already allows) in live mode. On save: build the new machine, rewire the host objects to it, replay the input events from the event log on a manual clock. All of that is above the C++ value rules. |
| "Pressing d in alarm mode should also toggle the chime" | `watch.scxml` | Same as above. Spec and tests come first (CLAUDE.md), so the agent edits three files. |
| "Year should wrap at 2099 → 2000, not 1980" | `WatchModel.cpp` (`model.increment` rules) | Rebuild and restart, then restore state (the replay above, or snapshot the values). Swapping libraries at run time is the last resort. |
| "Log lines should show a timestamp" | `TransitionTracer.cpp` | Rebuild and restart. |

The SCXML row is the interesting one. In this design behaviour is data, so making
it live is a host feature, not a C++ hot-reload problem. Replaying inputs is
feasible because every input already goes through `ButtonRouter` and is logged
(`▶ …`), and time can already be driven manually (`--manual-time`, `advance:`/`clock:` steps).

## 5. For agents in the loop

- Edit only `shared/qml/*`, `LcdView.mjs` or `layout.json` for live changes, and read
  stderr for `live:` lines. A failed reload names the source file and line, and the
  previous UI keeps running.
- `tst_lcd` checks `LcdView.mjs`, so run `ctest` before committing a live edit to it.
- A live edit is a normal working-tree change. Review and commit it like any other.
