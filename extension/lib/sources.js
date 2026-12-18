// SPDX-License-Identifier: GPL-2.0-or-later
// Everything that can produce results. Each result is a plain object:
// {key, title, subtitle, score, icon(size), activate(), reveal?(), copy?}

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as ParentalControlsManager from 'resource:///org/gnome/shell/misc/parentalControlsManager.js';
import * as RemoteSearch from 'resource:///org/gnome/shell/ui/remoteSearch.js';
import * as SystemActions from 'resource:///org/gnome/shell/misc/systemActions.js';

import {calculate} from './calc.js';
import {FileIndex} from './fileIndex.js';
import {fold, score} from './match.js';

// Files and arithmetic are handled here already.
const SKIPPED_PROVIDERS = ['org.gnome.Nautilus.desktop', 'org.gnome.Calculator.desktop'];
// Most content hits can be in excluded folders, so ask for plenty and filter.
const CONTENT_LIMIT = 5000;

const themedIcon = name => size => new St.Icon({icon_name: name, icon_size: size});

/** Run a command outside the shell process and return what it prints. */
async function run(args, input, cancellable) {
    let flags = Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE;
    if (input !== null)
        flags |= Gio.SubprocessFlags.STDIN_PIPE;
    const proc = Gio.Subprocess.new(args, flags);
    const bytes = input === null ? null : new GLib.Bytes(new TextEncoder().encode(input));
    try {
        const output = await new Promise((resolve, reject) => {
            proc.communicate_async(bytes, cancellable, (source, result) => {
                try {
                    resolve(source.communicate_finish(result)[1]);
                } catch (e) {
                    reject(e);
                }
            });
        });
        return new TextDecoder().decode(output.toArray());
    } catch (e) {
        proc.force_exit();
        throw e;
    }
}

function launchContext() {
    return global.create_app_launch_context(global.get_current_time(), -1);
}

function openUri(uri) {
    Gio.AppInfo.launch_default_for_uri_async(uri, launchContext(), null, (_source, result) => {
        try {
            Gio.AppInfo.launch_default_for_uri_finish(result);
        } catch (e) {
            Main.notifyError('Quick Search could not open this', e.message);
        }
    });
}

function revealInFiles(uri) {
    Gio.DBus.session.call('org.freedesktop.FileManager1', '/org/freedesktop/FileManager1',
        'org.freedesktop.FileManager1', 'ShowItems',
        new GLib.Variant('(ass)', [[uri], '']), null,
        Gio.DBusCallFlags.NONE, -1, null, (bus, result) => {
            try {
                bus.call_finish(result);
            } catch (e) {
                Main.notifyError('Quick Search could not show this file', e.message);
            }
        });
}

function shortPath(path) {
    const home = GLib.get_home_dir();
    return path === home || path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path;
}

function fileResult(path, isDir, value) {
    const uri = GLib.filename_to_uri(path, null);
    const gicon = isDir
        ? new Gio.ThemedIcon({name: 'folder'})
        : Gio.content_type_get_icon(Gio.content_type_guess(path, null)[0]);
    return {
        key: `file:${path}`,
        title: GLib.path_get_basename(path),
        subtitle: shortPath(GLib.path_get_dirname(path)),
        score: value,
        icon: size => new St.Icon({gicon, icon_size: size}),
        activate: () => openUri(uri),
        reveal: () => revealInFiles(uri),
        copy: path,
    };
}

export class Sources {
    constructor(settings) {
        this._settings = settings;
        this._appSystem = Shell.AppSystem.get_default();
        this._systemActions = SystemActions.getDefault();
        this._parentalControls = ParentalControlsManager.getDefault();
        this._searchSettings = new Gio.Settings({schema_id: 'org.gnome.desktop.search-providers'});
        this._providers = null;
        this.files = new FileIndex(settings);

        this._appsChangedId = this._appSystem.connect('installed-changed', () => {
            this._apps = null;
            this._providers = null;
        });
        this._searchChangedId = this._searchSettings.connect('changed', () => {
            this._providers = null;
        });
    }

    destroy() {
        this._appSystem.disconnect(this._appsChangedId);
        this._searchSettings.disconnect(this._searchChangedId);
        this._searchSettings = null;
        this._apps = null;
        this._providers = null;
        this.files.destroy();
    }

    /** Called when the box opens, so data is fresh by the time of typing. */
    prepare() {
        this.files.refresh().catch(logError);
        this._systemActions.forceUpdate();
        this._providers ??= RemoteSearch.loadRemoteSearchProviders(this._searchSettings)
            .filter(provider => !SKIPPED_PROVIDERS.includes(provider.id));
    }

    /** Instant results, best group first. */
    searchNow(text) {
        const query = fold(text.trim()).replace(/\s+/g, ' ');
        if (!query)
            return [];
        const terms = query.split(' ');
        const groups = [
            {title: 'Applications', results: this._searchApps(query, terms)},
            {title: 'Open Windows', results: this._searchWindows(query, terms)},
            {title: 'System', results: this._searchActions(terms)},
            {title: 'Files and Folders', results: this._searchFiles(query, terms)},
        ].filter(group => group.results.length > 0);
        groups.sort((a, b) => b.results[0].score - a.results[0].score);

        const answer = calculate(text);
        if (answer !== null) {
            groups.unshift({
                title: 'Calculator',
                results: [{
                    key: 'calc',
                    title: `= ${answer}`,
                    subtitle: 'Press Enter to copy',
                    icon: themedIcon('accessories-calculator-symbolic'),
                    activate: () => St.Clipboard.get_default()
                        .set_text(St.ClipboardType.CLIPBOARD, answer),
                    copy: answer,
                }],
            });
        }
        return groups;
    }

    webGroup(text) {
        const template = this._settings.get_string('web-search-url');
        const query = text.trim();
        if (!query || !/^https?:\/\/.*%s/.test(template))
            return null;
        return {
            title: 'Web',
            results: [{
                key: 'web',
                title: `Search the web for “${query}”`,
                subtitle: '',
                icon: themedIcon('web-browser-symbolic'),
                activate: () => openUri(template.replace('%s', () => encodeURIComponent(query))),
            }],
        };
    }

    /** Slower results; calls onGroup(index, group) as each one arrives. */
    searchLater(text, cancellable, onGroup) {
        const trimmed = text.trim();
        if (trimmed.length < 2)
            return;
        const terms = trimmed.split(/\s+/);
        const deliver = (index, promise) => promise.then(group => {
            if (group && group.results.length > 0 && !cancellable.is_cancelled())
                onGroup(index, group);
        }).catch(e => {
            if (!cancellable.is_cancelled())
                console.warn(`Quick Search: ${e.message}`);
        });

        (this._providers ?? []).forEach((provider, index) =>
            deliver(index, this._searchProvider(provider, terms, cancellable)));
        if (this._settings.get_boolean('search-contents') && trimmed.length >= 3)
            deliver(1000, this._searchContents(trimmed, cancellable));
    }

    _installedApps() {
        this._apps ??= this._appSystem.get_installed()
            .filter(info => info.should_show())
            .map(info => ({id: info.get_id(), folded: fold(info.get_name())}));
        return this._apps;
    }

    _searchApps(query, terms) {
        const scores = new Map();
        for (const {id, folded} of this._installedApps()) {
            const value = score(query, terms, folded);
            if (value > 0)
                scores.set(id, value + 250);
        }
        // The shell's own search adds keyword matches ("browser" -> Firefox).
        Shell.AppSystem.search(query).forEach((group, index) => {
            for (const id of group) {
                if (!scores.has(id))
                    scores.set(id, Math.max(450 - index * 50, 100));
            }
        });

        const usage = Shell.AppUsage.get_default();
        return [...scores]
            .map(([id, value]) => ({id, value, app: this._appSystem.lookup_app(id)}))
            .filter(({app}) => app && this._parentalControls.shouldShowApp(app.app_info))
            .sort((a, b) => b.value - a.value || usage.compare(a.id, b.id))
            .slice(0, 5)
            .map(({id, value, app}) => ({
                key: `app:${id}`,
                title: app.get_name(),
                subtitle: app.get_description() ?? '',
                score: value,
                icon: size => app.create_icon_texture(size),
                activate: () => app.activate(),
            }));
    }

    _searchWindows(query, terms) {
        const tracker = Shell.WindowTracker.get_default();
        return global.display.get_tab_list(Meta.TabList.NORMAL_ALL, null)
            .map(window => {
                const title = window.get_title() ?? '';
                const app = tracker.get_window_app(window);
                const value = score(query, terms, fold(title));
                return {
                    key: `window:${window.get_id()}`,
                    title,
                    subtitle: app?.get_name() ?? '',
                    score: value > 0 ? value + 200 : 0,
                    icon: size => app?.create_icon_texture(size) ??
                        themedIcon('focus-windows-symbolic')(size),
                    activate: () => Main.activateWindow(window),
                };
            })
            .filter(result => result.score > 0)
            .sort((a, b) => b.score - a.score)
            .slice(0, 4);
    }

    _searchActions(terms) {
        // Two letters at least: "s" alone should not suggest suspending.
        if (terms.join('').length < 2)
            return [];
        return this._systemActions.getMatchingActions(terms).map(id => ({
            key: `action:${id}`,
            title: this._systemActions.getName(id),
            subtitle: '',
            // Above files: "lock" should offer Lock Screen before yarn.lock.
            score: 900,
            icon: themedIcon(this._systemActions.getIconName(id)),
            activate: () => this._systemActions.activateAction(id),
        }));
    }

    _searchFiles(query, terms) {
        if (query.length < 2)
            return [];
        return this.files.search(query, terms, 7)
            .map(({entry, score: value}) => fileResult(entry.path, entry.isDir, value));
    }

    async _searchProvider(provider, terms, cancellable) {
        const ids = await provider.getInitialResultSet(terms, cancellable);
        if (ids.length === 0 || cancellable.is_cancelled())
            return null;
        const metas = await provider.getResultMetas(provider.filterResults(ids, 3), cancellable);
        return {
            title: provider.appInfo.get_name(),
            results: metas.map(meta => ({
                key: `${provider.id}:${meta.id}`,
                title: meta.name,
                subtitle: (meta.description ?? '').replace(/\s+/g, ' '),
                icon: size => meta.createIcon(size) ??
                    new St.Icon({gicon: provider.appInfo.get_icon(), icon_size: size}),
                activate: () => {
                    provider.activateResult(meta.id, terms);
                    if (meta.clipboardText) {
                        St.Clipboard.get_default()
                            .set_text(St.ClipboardType.CLIPBOARD, meta.clipboardText);
                    }
                },
                copy: meta.clipboardText,
            })),
        };
    }

    /**
     * LocalSearch reads PDFs and office documents but ignores git projects, so
     * plain text files are searched directly as well.
     */
    async _searchContents(text, cancellable) {
        const [documents, textFiles] = await Promise.all([
            this._searchDocuments(text, cancellable),
            this._searchTextFiles(text, cancellable),
        ]);
        const paths = new Set([...documents.slice(0, 4), ...textFiles, ...documents]);
        return {
            title: 'Inside Files',
            results: [...paths].slice(0, 20).map(path => fileResult(path, false, 0)),
            limit: 7,
        };
    }

    async _searchDocuments(text, cancellable) {
        if (!GLib.find_program_in_path('localsearch'))
            return [];
        const output = await run(
            ['localsearch', 'search', '--files', `--limit=${CONTENT_LIMIT}`, '--', text],
            null, cancellable);
        const paths = [];
        for (const line of output.split('\n')) {
            // Lines may be indented and coloured; keep only the address.
            // eslint-disable-next-line no-control-regex
            const uri = line.replace(/\x1b\[[0-9;]*m/g, '').trim();
            if (!uri.startsWith('file://'))
                continue;
            try {
                const [path] = GLib.filename_from_uri(uri);
                if (!this.files.isExcluded(path))
                    paths.push(path);
            } catch {
                // Not a local path; skip it.
            }
            if (paths.length >= 20)
                break;
        }
        return paths;
    }

    async _searchTextFiles(text, cancellable) {
        const candidates = this.files.textCandidates();
        if (!candidates)
            return [];
        const output = await run(
            ['xargs', '-0', 'grep', '-IliFsZ', '-e', text, '--'], candidates, cancellable);
        return output.split('\0', 20).filter(path => path);
    }
}
