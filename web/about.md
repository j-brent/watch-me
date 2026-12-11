# Editing a running Qt app: how this site came about

This site runs Harel's 1987 watch statechart as a real Qt application, compiled to
WebAssembly. The [live page](live.html) lets you change its user interface while it
runs. This page explains why it was built, how it works and which decisions shaped it.

## The impetus

It started with a question about Smalltalk. In Smalltalk you can change a program
while it is running. You edit a method in the debugger, resume, and the next call
uses the new code. Nothing is "built". How close can a C++ application with a
Qt/QML user interface get to that?

The practical motive is a production C++/Qt touchscreen app. There, product owners
and designers want to change things quickly, together with coding agents, without
breaking anything. If they could edit the app *while it runs* and see the result at
once, the loop from "please change this" to "yes, that's it" would take seconds.

## Why Smalltalk can do it and C++ cannot

In Smalltalk the running program and its source are the same thing. A virtual
machine runs an *image*, an object database that also holds the classes, the
compiler and the debugger. A class is a live object with a table of methods.
Compiling a method replaces one entry in that table, and the next message sent
uses it.

C++ discards all of that at compile time. Field offsets, vtables and inlined calls
are baked into machine code, and no object at run time stands for a class. You can
patch function bodies into a running C++ process (tools such as
[jet-live](https://github.com/ddovod/jet-live) do), but a change to a class layout
or a function signature needs a restart. Even swapping a whole shared library is
hard. A library often cannot be unloaded: macOS refuses as soon as it uses
`thread_local`, and glibc refuses when it has GCC's `STB_GNU_UNIQUE` symbols. Every
live object, Qt meta-object and QML type registration also still points into the
old code.

## The goal for this first step

Don't fight C++. Find the **boundary** in the application below which nothing needs
to change often. Then make everything above it live: interpreted, reloadable, and
editable by people and agents. Measure how much of the app that covers, and decide
what to do about the rest later.

## The boundary in this application

The repository already draws the boundary (`docs/HOST-CONTRACT.md`).
Behaviour, values and appearance live in separate layers.

| Layer | Files | What it decides | Live? |
|---|---|---|---|
| UI | `shared/qml/*.qml` | layout, look, input forwarding, the statechart view | **yes** |
| Display logic | `shared/qml/LcdView.mjs` | what the LCD shows for each state | **yes** |
| View hints | `shared/statechart/layout.json` | button placement, chart layout | **yes** |
| Behaviour | `shared/statechart/watch.scxml` | every mode, transition, timeout | not yet: compiled in |
| Host (C++) | `cpp/src/` | values and their rules, clock, event log | no: rebuild |

The decisive property is that **QML holds no application state**. The statechart's
current configuration, the clock, the alarms and the event log all live in C++
objects. The UI only receives them. So the whole UI can be thrown away and rebuilt
from edited files without the watch noticing. It stays in the mode it was in.

<figure>
<img src="about-structure.svg" alt="Nested structure of the live page: a browser tab contains the editor and one WebAssembly process; inside it the C++ host objects run for the whole session while the QML UI is a generation that is replaced on every reload.">
<figcaption>What lives how long on the live page. The boxes nest the way the
parts contain each other.</figcaption>
</figure>

## How it is implemented

### On the desktop: a development build that reloads the UI

A CMake option, `WATCHME_LIVE`, is off by default and refused for release
packages. It makes the app load its QML from the source tree instead of from the
compiled module, and watch those files. On every change it:

1. checks whether any file's *content* changed (not its timestamp);
2. copies `shared/qml` into a new *generation* folder and loads `Main.qml` from
   there with a fresh QML engine, handing it the same C++ objects as before;
3. on success, moves the new window to where the old one was and deletes the old
   one. On failure, it keeps the old UI and prints the errors with the paths of
   the *source* files.

A reload takes about 70 ms on the desktop.

### In the browser: the same app, compiled to WebAssembly

The site is the same C++, SCXML and QML, built with Qt 6.8 for WebAssembly. Both
pages load the same binary. [index.html](index.html) just shows the watch.
[live.html](live.html) starts it with `--live /live` and adds an editor:

1. The page fetches the published copies of the QML files and `layout.json`,
   applies any edits saved in this browser, and writes them into the app's
   in-memory file system before the app starts.
2. When you edit, the page rewrites the changed files and calls
   `watchmeLiveReload()`, a C++ function exported to JavaScript. The same reload
   code as on the desktop runs, and takes about 0.3–0.8 s here.
3. Every Qt message is passed back to the page, so errors appear next to the editor
   with links to the line.
4. Your edits stay in your browser until you reset them. *Download patch* turns
   them into a file that `git apply` accepts, so a good change can go back into the
   repository.

## Decisions

**1. Find the boundary before attempting hot code swapping.**
Swapping libraries at run time only works across a clean interface with state
handed over, which *is* the boundary. Once the boundary exists, reloading the
interpreted layer above it already covers most change requests.

**2. Our own reload mode rather than only Qt's `qmlpreview`.**
Qt 6.12's `qmlpreview` patches QML in place and needs no code. It keeps
QML-local state for small edits. But it missed edits to the JavaScript module and the
JSON hints, and it needs Qt 6.12 and a debug socket. Our own mode works on
Qt 6.8, the version the project requires, and covers all three file types. Both
are documented in `docs/LIVE-EDITING.md`.

**3. Rebuild the whole UI, not patch it.**
Rebuilding is simple and predictable: what you see is exactly what the files say.
The cost is that state kept only in QML (chart zoom, a selection) is reset. That is
acceptable because the application state lives below the boundary.

**4. A fresh copy of the files for every reload.**
The first version reloaded with a new engine and still showed the old UI. Qt
keeps compiled QML for the whole process, keyed by file URL, for as long as any
object still uses it, and the old window was still up. A new folder per reload
gives new URLs, so the edited files are compiled while the old UI stays up as a
fallback.

**5. A broken edit never takes the app down.**
The new UI is built before the old one is removed. If it fails to load, the old one
stays and the errors point at the source line. If the saved edits are already
broken when the app starts, it waits for a fix instead of exiting.

**6. The web version is the real app, not a JavaScript port.**
A port would be a second implementation to keep in step, and its live mode would
not be editing the real QML. Compiling the real app costs about 24 MB of download,
but what you edit here is what ships.

**7. Edits stay in the browser; git stays the source of truth.**
GitHub Pages serves files and cannot accept changes, and an editable public site
would need accounts and review anyway. So edits are personal and temporary, and
the way back is a patch that goes through normal review.

**8. Publishing is manual.**
The site is published only when someone starts the Pages workflow. Pull requests
build it as a check.

## What is not live yet

- **Behaviour.** "Leave update mode after 30 seconds instead of 2 minutes" is an
  edit to `watch.scxml`, which is compiled in today. Because behaviour here is a
  data file, the next step is to load it at run time. On a change, the app would
  build the new state machine and replay the logged inputs to get back to the same
  state. That needs no C++ hot swapping.
- **Value rules in C++** (e.g. how the year wraps when you set it) need a rebuild
  and a restart. With the state restored afterwards, that can still feel close to
  live. Swapping libraries at run time is the last resort.

## Further reading in the repository

- `docs/LIVE-EDITING.md`: the boundary, both desktop options, test results
- `docs/WEB.md`: how the web build and the live page work, and their limits
- `docs/HOST-CONTRACT.md`: the boundary between the statechart, the C++ host and the QML
- `docs/DESIGN-NOTES.md`: every decision, D-27 and D-28 for this work

Sources: [Qt: Hot reload in Qt 6.12](https://www.qt.io/blog/hot-reload-in-qt-6.12) ·
[Qt for WebAssembly](https://doc.qt.io/qt-6/wasm.html) ·
[jet-live](https://github.com/ddovod/jet-live) ·
[Apple: what stops dlclose](https://developer.apple.com/forums/thread/664480) ·
[GCC: STB_GNU_UNIQUE and dlclose](https://gcc.gnu.org/ml/gcc-bugs/2016-07/msg02356.html) ·
D. Harel, *Statecharts: A visual formalism for complex systems*,
[doi:10.1016/0167-6423(87)90035-9](https://doi.org/10.1016/0167-6423(87)90035-9)
