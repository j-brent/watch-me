#include "LiveReload.h"

#include <QCoreApplication>
#include <QDir>
#include <QDirIterator>
#include <QElapsedTimer>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QQmlComponent>
#include <QQmlEngine>
#include <QQuickWindow>
#include <QRegularExpression>
#include <QUrl>

#ifdef __EMSCRIPTEN__
#include <emscripten/bind.h>
#include <emscripten/val.h>
#endif

namespace {
// "<tmp>/gen-7/Lcd.qml:34" -> "<source>/qml/Lcd.qml:34" in everything Qt prints,
// so error locations point at the files to edit.
// https://doc.qt.io/qt-6/qtlogging.html#qInstallMessageHandler
QRegularExpression g_generationPath;
QString g_sourcePath;
QtMessageHandler g_previousHandler = nullptr;

QString toSourcePath(QString text)
{
    return g_generationPath.pattern().isEmpty() ? text : text.replace(g_generationPath, g_sourcePath);
}

void rewritingHandler(QtMsgType type, const QMessageLogContext &ctx, const QString &msg)
{
    const QString text = toSourcePath(msg);
    g_previousHandler(type, ctx, text);
#ifdef __EMSCRIPTEN__
    // Qt prints to the browser console itself (not through Emscripten's
    // printErr), so hand every message to the page as well, if it listens.
    const emscripten::val listener = emscripten::val::global("watchmeLiveMessage");
    if (listener.typeOf().as<std::string>() == "function")
        listener(text.toStdString());
#endif
}

#ifdef __EMSCRIPTEN__
// The page's handle on the one LiveReload instance (web/live.js).
// https://emscripten.org/docs/porting/connecting_cpp_and_javascript/embind.html
LiveReload *g_instance = nullptr;

void reloadFromJs()
{
    if (g_instance)                      // queued: never re-enter the event loop from JS
        QMetaObject::invokeMethod(g_instance, [] { g_instance->requestReload(); }, Qt::QueuedConnection);
}

EMSCRIPTEN_BINDINGS(watchme_live)
{
    emscripten::function("watchmeLiveReload", &reloadFromJs);
}
#endif

// The files whose edits rebuild the UI.
bool isWatched(const QString &path)
{
    return path.endsWith(QLatin1String(".qml")) || path.endsWith(QLatin1String(".mjs"))
        || path.endsWith(QLatin1String(".js")) || path.endsWith(QLatin1String("layout.json"));
}
}

LiveReload::LiveReload(const QString &sharedDir, const QVariantMap &hostObjects, QObject *parent)
    : QObject(parent), m_dir(QDir(sharedDir).absolutePath()), m_hostObjects(hostObjects)
{
    // The host objects are created once in main.cpp and outlive every UI.
    // https://doc.qt.io/qt-6/qqmlengine.html#setObjectOwnership
    for (const QVariant &v : std::as_const(m_hostObjects))
        if (auto *o = v.value<QObject *>())
            QQmlEngine::setObjectOwnership(o, QQmlEngine::CppOwnership);

    // Editors save in bursts (temp file, rename, chmod): wait for the burst to end.
    m_debounce.setSingleShot(true);
    m_debounce.setInterval(120);
    connect(&m_debounce, &QTimer::timeout, this, &LiveReload::reload);
    // A file replaced by an atomic save is dropped from the watcher; the directory
    // signal tells us, and watchFiles() adds the new file again.
    // https://doc.qt.io/qt-6/qfilesystemwatcher.html
    connect(&m_watcher, &QFileSystemWatcher::fileChanged, this, &LiveReload::onChanged);
    connect(&m_watcher, &QFileSystemWatcher::directoryChanged, this, &LiveReload::onChanged);
    m_watcher.addPath(m_dir + QLatin1String("/qml"));
    m_watcher.addPath(m_dir + QLatin1String("/statechart"));
    watchFiles();

    // Canonical, so the macOS /var -> /private/var symlink cannot hide a match.
    m_generationRoot = QFileInfo(m_generations.path()).canonicalFilePath();
    g_generationPath = QRegularExpression(QRegularExpression::escape(m_generationRoot)
                                          + QStringLiteral("/gen-\\d+/"));
    g_sourcePath = m_dir + QLatin1String("/qml/");
    g_previousHandler = qInstallMessageHandler(rewritingHandler);
#ifdef __EMSCRIPTEN__
    g_instance = this;
#endif
}

LiveReload::~LiveReload()
{
    delete m_root.data();
    qInstallMessageHandler(g_previousHandler);
    g_generationPath = QRegularExpression();
#ifdef __EMSCRIPTEN__
    g_instance = nullptr;
#endif
}

bool LiveReload::load()
{
    QString errors;
    m_seen = fingerprint();
    if (!create(&errors)) {
        // Keep watching: the window appears as soon as the files load again.
        qCritical("live: reload failed, no UI yet; fix the files below and save:\n%s", qPrintable(errors));
        return false;
    }
    qInfo("live: watching %s/qml and %s/statechart/layout.json", qPrintable(m_dir), qPrintable(m_dir));
    return true;
}

void LiveReload::onChanged()
{
    watchFiles();
    m_debounce.start();
}

void LiveReload::reload()
{
    const auto now = fingerprint();
    if (now == m_seen)                   // e.g. an editor's swap file came and went
        return;
    m_seen = now;

    QElapsedTimer t;
    t.start();
    // Keep the old UI until the new one exists: a broken edit must not take the app down.
    std::unique_ptr<QQmlEngine> oldEngine = std::move(m_engine);
    QPointer<QObject> oldRoot = m_root;
    QString errors;
    if (!create(&errors)) {
        m_engine = std::move(oldEngine);
        m_root = oldRoot;
        qWarning("live: reload failed, keeping the previous UI:\n%s", qPrintable(errors));
        return;
    }
    auto *oldWin = qobject_cast<QQuickWindow *>(oldRoot);
    if (auto *win = qobject_cast<QQuickWindow *>(m_root.data()); win && oldWin) {
        win->setGeometry(oldWin->geometry());
        win->setWindowStates(oldWin->windowStates());
    }
    // The old window goes first, then its engine (deleteLater runs in posting order),
    // then the old generation's files.
    if (oldRoot)
        oldRoot->deleteLater();
    if (oldEngine) {                     // none if the first load failed
        const QString oldDir = oldEngine->property("liveGeneration").toString();
        connect(oldEngine.get(), &QObject::destroyed, [oldDir] { QDir(oldDir).removeRecursively(); });
        oldEngine.release()->deleteLater();
    }
    qInfo("live: reloaded in %lld ms", static_cast<long long>(t.elapsed()));
    emit reloaded(m_root);
}

bool LiveReload::create(QString *errors)
{
    auto engine = std::make_unique<QQmlEngine>();
    // Same quit behaviour as QQmlApplicationEngine: Qt.quit() ends the app.
    connect(engine.get(), &QQmlEngine::quit, QCoreApplication::instance(), &QCoreApplication::quit,
            Qt::QueuedConnection);

    QVariantMap props = m_hostObjects;
    bool layoutOk = false;
    props.insert(QStringLiteral("appLayout"), readLayout(&layoutOk));
    if (!layoutOk) {
        errors->append(QStringLiteral("statechart/layout.json is not valid JSON\n"));
        return false;
    }

    // Main.qml from a fresh copy of the source tree: its siblings (WatchFace, Lcd, …)
    // and LcdView.mjs resolve as files next to it, not from the compiled module.
    // https://doc.qt.io/qt-6/qqmlcomponent.html#createWithInitialProperties
    const QString gen = copyGeneration();
    if (gen.isEmpty()) {
        errors->append(QStringLiteral("could not copy %1/qml\n").arg(m_dir));
        return false;
    }
    engine->setProperty("liveGeneration", gen);
    QQmlComponent component(engine.get(), QUrl::fromLocalFile(gen + QLatin1String("/Main.qml")));
    QObject *root = component.isReady() ? component.createWithInitialProperties(props) : nullptr;
    if (!root) {
        for (const QQmlError &e : component.errors())
            errors->append(toSourcePath(e.toString()) + QLatin1Char('\n'));
        engine.reset();
        QDir(gen).removeRecursively();
        if (errors->isEmpty())
            errors->append(QStringLiteral("Main.qml did not create an object\n"));
        return false;
    }
    m_engine = std::move(engine);
    m_root = root;
    return true;
}

QString LiveReload::copyGeneration()
{
    if (!m_generations.isValid())
        return {};
    const QString gen = m_generationRoot + QStringLiteral("/gen-%1").arg(++m_generation);
    if (!QDir().mkpath(gen))
        return {};
    QDirIterator it(m_dir + QLatin1String("/qml"), QDir::Files);
    while (it.hasNext()) {
        const QFileInfo fi(it.next());
        if (!QFile::copy(fi.filePath(), gen + QLatin1Char('/') + fi.fileName()))
            return {};
    }
    return gen;
}

void LiveReload::watchFiles()
{
    const QStringList already = m_watcher.files();
    QStringList add;
    for (const QString &sub : {QStringLiteral("/qml"), QStringLiteral("/statechart")}) {
        QDirIterator it(m_dir + sub, QDir::Files);
        while (it.hasNext()) {
            const QString f = it.next();
            if (isWatched(f) && !already.contains(f))
                add << f;
        }
    }
    if (!add.isEmpty())
        m_watcher.addPaths(add);
}

QHash<QString, QString> LiveReload::fingerprint() const
{
    QHash<QString, QString> h;
    for (const QString &sub : {QStringLiteral("/qml"), QStringLiteral("/statechart")}) {
        QDirIterator it(m_dir + sub, QDir::Files);
        while (it.hasNext()) {
            // Content, not mtime: the browser's in-memory file system has coarse
            // timestamps, and two quick edits of the same length must still count.
            const QString path = it.next();
            QFile f(path);
            if (isWatched(path) && f.open(QIODevice::ReadOnly))
                h.insert(path, QString::number(qHash(f.readAll()), 16));
        }
    }
    return h;
}

QVariantMap LiveReload::readLayout(bool *ok) const
{
    *ok = true;
    QFile f(m_dir + QLatin1String("/statechart/layout.json"));
    if (!f.open(QIODevice::ReadOnly))
        return {};                       // like the compiled host: no hints, no error
    QJsonParseError err;
    const QJsonDocument doc = QJsonDocument::fromJson(f.readAll(), &err);
    if (err.error != QJsonParseError::NoError) {
        qWarning("live: %s: %s at offset %d", qPrintable(f.fileName()),
                 qPrintable(err.errorString()), err.offset);
        *ok = false;
    }
    return doc.toVariant().toMap();
}
