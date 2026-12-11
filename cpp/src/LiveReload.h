#pragma once
// Development only (CMake option WATCHME_LIVE, off by default): load the UI from
// the source tree instead of the compiled QML module, watch shared/qml and
// shared/statechart/layout.json, and rebuild the UI whenever one of them changes.
//
// What survives a reload: everything outside QML, i.e. the statechart's
// configuration, the clock, alarm times, stopwatch and the event log (they live in
// the host objects, which are created once in main.cpp and handed to every new UI
// as Main.qml's required properties). What does not: state kept only in QML
// (statechart-view zoom/pan/selection, text typed into the sim panel).
// docs/LIVE-EDITING.md explains the boundary and the alternatives.
//
// Each load copies shared/qml into a new generation folder and loads it from
// there with a fresh QQmlEngine. Qt keeps compiled QML process-wide, keyed by URL,
// for as long as any object still uses it; a new URL is the only reliable way to
// get the edited files compiled while the old UI is still up (it stays up until
// the new one has loaded, so a broken edit never takes the app down). Messages
// and errors that name a generation folder are rewritten to the source path.

#include <QObject>
#include <QFileSystemWatcher>
#include <QHash>
#include <QPointer>
#include <QTemporaryDir>
#include <QTimer>
#include <QVariantMap>
#include <memory>

class QQmlEngine;

class LiveReload : public QObject
{
    Q_OBJECT
public:
    // sharedDir: the repository's shared/ directory (qml/ and statechart/ below it).
    // hostObjects: Main.qml's required properties except appLayout, which is read
    // from sharedDir/statechart/layout.json on every load.
    LiveReload(const QString &sharedDir, const QVariantMap &hostObjects, QObject *parent = nullptr);
    ~LiveReload() override;

    bool load();                         // first load; false if it failed (still watching)
    QObject *root() const { return m_root; }

    // Check the files now instead of waiting for the watcher. The web page calls
    // it (as Module.watchmeLiveReload()) after writing an edit into the
    // in-memory file system, where there is no file-change notification.
    void requestReload() { onChanged(); }

signals:
    void reloaded(QObject *root);

private:
    void onChanged();
    void reload();
    bool create(QString *errors);
    void watchFiles();
    QHash<QString, QString> fingerprint() const;
    QVariantMap readLayout(bool *ok) const;

    QString copyGeneration();

    QString m_dir;
    QTemporaryDir m_generations;         // gen-1, gen-2, … : one copy of shared/qml per load
    QString m_generationRoot;            // m_generations, canonical
    int m_generation = 0;
    QVariantMap m_hostObjects;
    std::unique_ptr<QQmlEngine> m_engine;
    QPointer<QObject> m_root;
    QFileSystemWatcher m_watcher;
    QTimer m_debounce;
    QHash<QString, QString> m_seen;      // file -> content hash at the last load
};
