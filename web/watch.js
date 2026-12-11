// Starts the Qt for WebAssembly build of watch-me (the same C++, SCXML and QML as
// the desktop app) in a container element. Used by index.html and live.html.
// Needs qtloader.js and watch-me.js loaded first (classic scripts: they define
// the globals qtLoad and watch_me_entry).
// https://doc.qt.io/qt-6/wasm.html#deploying-applications-on-the-web

export async function startWatch({ container, args = [], preRun = [], onStdout, onStderr, onLoaded, onExit }) {
    if (typeof qtLoad !== 'function' || typeof watch_me_entry !== 'function')
        throw new Error('qtloader.js or watch-me.js did not load');
    // qtLoad passes the whole object to Emscripten: arguments, print, printErr and
    // preRun are Emscripten Module settings; qt.* are qtloader's.
    return qtLoad({
        arguments: args,
        print: (text) => { console.log(text); onStdout?.(text); },
        printErr: (text) => { console.warn(text); onStderr?.(text); },
        preRun,
        qt: {
            containerElements: [container],
            entryFunction: watch_me_entry,
            // The desktop app uses Fusion; Qt's wasm default style sizes the
            // spin boxes of the simulation panel too small for their digits.
            environment: { QT_QUICK_CONTROLS_STYLE: 'Fusion' },
            onLoaded,
            onExit,
        },
    });
}

// The loading screen while the ~24 MB of WebAssembly download and compile.
export function showLoading(container, text) {
    const el = document.createElement('div');
    el.className = 'loading';
    el.innerHTML = '<div class="spinner"></div><p></p>';
    el.querySelector('p').textContent = text;
    container.appendChild(el);
    return {
        done() { el.remove(); },
        fail(message) {
            el.classList.add('failed');
            el.querySelector('p').textContent = message;
        },
    };
}
