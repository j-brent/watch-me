// The live editor. The files are the repository's own shared/qml/* and
// shared/statechart/layout.json, published next to this page (files.json lists
// them). They are written into the app's in-memory file system under /live, the
// app runs with `--live /live`, and every applied edit rewrites a file there and
// asks the app to reload (Module.watchmeLiveReload, cpp/src/LiveReload.cpp).
// The UI is rebuilt from the files; the statechart, clock and event log keep
// running in C++. Edits are kept in this browser (localStorage) until reset.

import { startWatch, showLoading } from './watch.js';
import { unifiedDiff } from './diff.js';

const STORE = 'watch-me.live.v1:';            // + repository path -> {base, text}
const LIVE_ROOT = '/live';                     // --live <dir> inside the app

const $ = (id) => document.getElementById(id);
const files = [];                              // {path, fsPath, base, text, mode}
let current = null;
let editor = null;
let app = null;                                // the Emscripten module once running
let applyTimer = 0;

// ---------------------------------------------------------------- files

async function loadFiles() {
    const manifest = await (await fetch('files.json', { cache: 'no-cache' })).json();
    for (const path of manifest.files) {
        const base = await (await fetch(path, { cache: 'no-cache' })).text();
        const saved = readSaved(path);
        files.push({
            path,
            fsPath: LIVE_ROOT + '/' + path.replace(/^shared\//, ''),     // shared/qml/X -> /live/qml/X
            base,
            text: saved ? saved.text : base,
            staleBase: saved ? saved.base !== base : false,               // the site changed under the edit
            mode: path.endsWith('.json') ? { name: 'javascript', json: true } : 'javascript',
        });
    }
}

function readSaved(path) {
    try { return JSON.parse(localStorage.getItem(STORE + path)); } catch { return null; }
}

function save(f) {
    try {
        if (f.text === f.base) localStorage.removeItem(STORE + f.path);
        else localStorage.setItem(STORE + f.path, JSON.stringify({ base: f.base, text: f.text }));
    } catch { /* storage full or blocked: edits still apply, they just won't survive a reload */ }
}

// ---------------------------------------------------------------- file list

function renderList() {
    const ul = $('files');
    ul.replaceChildren();
    let group = '';
    for (const f of files) {
        const dir = f.path.slice(0, f.path.lastIndexOf('/') + 1);
        if (dir !== group) {
            group = dir;
            const li = document.createElement('li');
            li.className = 'group';
            li.textContent = dir;
            ul.appendChild(li);
        }
        const li = document.createElement('li');
        li.textContent = f.path.slice(dir.length);
        li.title = f.path + (f.staleBase ? '\nThe published file changed since you edited it.' : '');
        li.classList.toggle('active', f === current);
        li.classList.toggle('modified', f.text !== f.base);
        li.classList.toggle('stale', f.staleBase && f.text !== f.base);
        li.onclick = () => open(f);
        ul.appendChild(li);
    }
}

// ---------------------------------------------------------------- editor

function makeEditor() {
    const host = $('code');
    if (window.CodeMirror) {
        const cm = CodeMirror(host, {
            lineNumbers: true, lineWrapping: true, indentUnit: 4, tabSize: 4, indentWithTabs: false,
            extraKeys: { 'Ctrl-S': applyNow, 'Cmd-S': applyNow },
        });
        cm.on('change', (_, change) => { if (change.origin !== 'setValue') edited(cm.getValue()); });
        return {
            set(text, mode) { cm.setOption('mode', mode); cm.setValue(text); cm.clearHistory(); },
            jump(line, col) {
                cm.focus(); cm.setCursor({ line: line - 1, ch: Math.max(0, (col || 1) - 1) });
                cm.scrollIntoView(null, 120);
                cm.addLineClass(line - 1, 'background', 'flash');
                setTimeout(() => cm.removeLineClass(line - 1, 'background', 'flash'), 1200);
            },
        };
    }
    // No CodeMirror (offline or blocked CDN): a plain text area does the job.
    const ta = document.createElement('textarea');
    ta.spellcheck = false;
    host.appendChild(ta);
    ta.addEventListener('input', () => edited(ta.value));
    ta.addEventListener('keydown', (e) => {
        if ((e.ctrlKey || e.metaKey) && e.key === 's') { e.preventDefault(); applyNow(); }
    });
    return {
        set(text) { ta.value = text; },
        jump(line) {
            const lines = ta.value.split('\n');
            const at = lines.slice(0, line - 1).reduce((n, l) => n + l.length + 1, 0);
            ta.focus(); ta.setSelectionRange(at, at + (lines[line - 1] || '').length);
        },
    };
}

function open(f, line, col) {
    if (current !== f) {
        current = f;
        editor.set(f.text, f.mode);
        renderList();
    }
    if (line) editor.jump(line, col);
}

function edited(text) {
    current.text = text;
    save(current);
    renderList();
    if ($('auto').checked) {
        clearTimeout(applyTimer);
        applyTimer = setTimeout(applyNow, 500);
    }
}

// ---------------------------------------------------------------- apply

// Writes the files whose text differs from what the app has; returns how many.
function writeAll(FS) {
    let changed = 0;
    for (const f of files) {
        if (f.written === f.text) continue;
        FS.mkdirTree(f.fsPath.slice(0, f.fsPath.lastIndexOf('/')));
        FS.writeFile(f.fsPath, f.text);
        f.written = f.text;
        changed++;
    }
    return changed;
}

function applyNow() {
    clearTimeout(applyTimer);
    if (!app) return;
    if (!writeAll(app.FS)) { status('no changes to apply'); return; }
    status('applying…');
    app.watchmeLiveReload();
}

// ---------------------------------------------------------------- messages

function status(text, cls = '') {
    const s = $('status');
    s.textContent = text;
    s.className = 'status ' + cls;
}

// "file:///live/qml/Lcd.qml:34:18: Unexpected token" -> a link to that line.
const LOCATION = /(?:file:\/\/)?\/live\/(qml\/[\w.-]+|statechart\/[\w.-]+)(?::(\d+))?(?::(\d+))?/g;

function log(text) {
    if (/GL Driver Message|^qt\.qpa\.|Detected locale|reconfigure your locale|UTF-8 locale/.test(text))
        return;
    if (text.startsWith('live: reloaded')) status(text.slice(6), 'ok');
    else if (text.startsWith('live: reload failed, no UI')) status('failed — fix the file and it loads', 'error');
    else if (text.startsWith('live: reload failed')) status('failed — previous UI kept', 'error');

    const line = document.createElement('div');
    if (/error|failed|unavailable|Unexpected|TypeError|ReferenceError|not defined|is not/i.test(text))
        line.className = 'err';
    else if (text.startsWith('live:'))
        line.className = 'info';
    let last = 0;
    for (const m of text.matchAll(LOCATION)) {
        line.append(text.slice(last, m.index));
        const f = files.find(x => x.fsPath === LIVE_ROOT + '/' + m[1]);
        const a = document.createElement('a');
        a.textContent = 'shared/' + m[1] + (m[2] ? ':' + m[2] : '') + (m[3] ? ':' + m[3] : '');
        if (f) { a.href = '#'; a.onclick = (e) => { e.preventDefault(); open(f, +m[2] || 1, +m[3]); }; }
        line.append(a);
        last = m.index + m[0].length;
    }
    line.append(text.slice(last));
    const c = $('console');
    c.appendChild(line);
    while (c.childElementCount > 400) c.firstChild.remove();
    c.scrollTop = c.scrollHeight;
}

// ---------------------------------------------------------------- buttons

function downloadPatch() {
    const patch = files.map(f => unifiedDiff(f.base, f.text, f.path)).join('');
    if (!patch) { status('no edits to download'); return; }
    const a = document.createElement('a');
    a.href = URL.createObjectURL(new Blob([patch], { type: 'text/x-diff' }));
    a.download = 'watch-me-live.patch';
    a.click();
    URL.revokeObjectURL(a.href);
    status('patch downloaded — apply with: git apply watch-me-live.patch', 'ok');
}

function reset(list) {
    for (const f of list) { f.text = f.base; f.staleBase = false; save(f); }
    editor.set(current.text, current.mode);
    renderList();
    applyNow();
}

// ---------------------------------------------------------------- start

const screen = $('screen');
const loading = showLoading(screen, 'Loading the watch (Qt for WebAssembly, about 24 MB)…');
try {
    await loadFiles();
    editor = makeEditor();
    open(files.find(f => f.path.endsWith('/WatchFace.qml')) || files[0]);
    $('apply').onclick = applyNow;
    $('reset-file').onclick = () => reset([current]);
    $('reset-all').onclick = () => { if (confirmReset()) reset(files); };
    $('patch').onclick = downloadPatch;
    $('clear-console').onclick = () => $('console').replaceChildren();
    const edits = files.filter(f => f.text !== f.base).length;
    if (edits) log(`live: ${edits} edited file(s) restored from this browser`);

    window.watchmeLiveMessage = log;      // every Qt message, from cpp/src/LiveReload.cpp
    app = await startWatch({
        container: screen,
        args: ['--auto-insert', '--live', LIVE_ROOT],
        preRun: [(Module) => writeAll(Module.FS)],
        onLoaded: () => { loading.done(); status('running', 'ok'); },
        onExit: (e) => loading.fail(`The app stopped${e.text ? ': ' + e.text : ''}.`),
    });
} catch (e) {
    loading.fail(`Could not start: ${e.message}`);
    console.error(e);
}

function confirmReset() {
    const n = files.filter(f => f.text !== f.base).length;
    return n === 0 || window.confirm(`Undo the edits in ${n} file(s)?`);
}
