// SPDX-License-Identifier: GPL-2.0-or-later
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {fold, score} from './match.js';

const MAX_ENTRIES = 200000;
const REFRESH_AFTER_US = 10 * GLib.USEC_PER_SEC;
const DAY = 86400;
// Limits for searching inside text files directly.
const TEXT_MAX_BYTES = 1024 * 1024;
const TEXT_MAX_FILES = 20000;

function expandHome(path) {
    return path === '~' || path.startsWith('~/')
        ? GLib.get_home_dir() + path.slice(1) : path;
}

/**
 * File names held in memory. `find` does the walking in its own process, so
 * the shell never blocks on the disk.
 */
export class FileIndex {
    constructor(settings) {
        this._settings = settings;
        this._entries = [];
        this._scannedAt = 0;
        this._cancellable = null;
    }

    get size() {
        return this._entries.length;
    }

    isExcluded(path) {
        const excluded = this._settings.get_strv('excluded-names');
        return path.split('/').some(part => excluded.includes(part));
    }

    _findArgs() {
        const roots = this._settings.get_strv('search-roots').map(expandHome)
            .filter(path => path.startsWith('/') && GLib.file_test(path, GLib.FileTest.IS_DIR));
        if (roots.length === 0)
            return null;

        const prune = ['-name', '.?*'];
        for (const name of this._settings.get_strv('excluded-names'))
            prune.push('-o', '-name', name);
        return ['find', '-H', ...roots, '-xdev', '-mindepth', '1',
            '(', '-type', 'd', '(', ...prune, ')', ')', '-prune', '-o',
            '-printf', '%y %s %T@ %p\\0'];
    }

    /** Rescan in the background unless the index is fresh or being built. */
    async refresh() {
        const now = GLib.get_monotonic_time();
        if (this._cancellable ||
            (this._scannedAt > 0 && now - this._scannedAt < REFRESH_AFTER_US))
            return;
        const args = this._findArgs();
        if (!args) {
            this._entries = [];
            return;
        }

        const cancellable = new Gio.Cancellable();
        this._cancellable = cancellable;
        let proc = null;
        try {
            proc = Gio.Subprocess.new(args,
                Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_SILENCE);
            const bytes = await new Promise((resolve, reject) => {
                proc.communicate_async(null, cancellable, (source, result) => {
                    try {
                        resolve(source.communicate_finish(result)[1]);
                    } catch (e) {
                        reject(e);
                    }
                });
            });
            // Exit status is ignored: one unreadable folder makes find "fail".
            this._entries = this._parse(new TextDecoder().decode(bytes.toArray()));
            this._scannedAt = GLib.get_monotonic_time();
        } catch (e) {
            proc?.force_exit();
            if (!cancellable.is_cancelled())
                console.warn(`Quick Search: could not index files: ${e.message}`);
        } finally {
            if (this._cancellable === cancellable)
                this._cancellable = null;
        }
    }

    _parse(text) {
        const entries = [];
        for (const record of text.split('\0')) {
            const sizeEnd = record.indexOf(' ', 2);
            const timeEnd = record.indexOf(' ', sizeEnd + 1);
            if (sizeEnd === -1 || timeEnd === -1)
                continue;
            const path = record.slice(timeEnd + 1);
            const name = path.slice(path.lastIndexOf('/') + 1);
            entries.push({
                path,
                name,
                folded: fold(name),
                isDir: record[0] === 'd',
                isFile: record[0] === 'f',
                size: parseInt(record.slice(2, sizeEnd)),
                mtime: parseFloat(record.slice(sizeEnd + 1, timeEnd)),
            });
            if (entries.length >= MAX_ENTRIES)
                break;
        }
        return entries.sort((a, b) => b.mtime - a.mtime);
    }

    /** Input for `xargs -0`: small visible files, most recently changed first. */
    textCandidates() {
        return this._entries
            .filter(entry => entry.isFile && !entry.name.startsWith('.') &&
                entry.size > 0 && entry.size <= TEXT_MAX_BYTES)
            .slice(0, TEXT_MAX_FILES)
            .map(entry => `${entry.path}\0`)
            .join('');
    }

    search(query, terms, limit) {
        const now = Date.now() / 1000;
        const needPath = terms.length > 1;
        const hits = [];
        for (const entry of this._entries) {
            let value = score(query, terms, entry.folded,
                needPath ? fold(entry.path) : '');
            if (value === 0)
                continue;
            // Recently changed files first, deeply nested ones last.
            const age = (now - entry.mtime) / DAY;
            value += age < 1 ? 60 : age < 7 ? 40 : age < 30 ? 20 : 0;
            value -= Math.min(entry.path.split('/').length, 15) * 4;
            hits.push({entry, score: value});
        }
        return hits.sort((a, b) => b.score - a.score).slice(0, limit);
    }

    destroy() {
        this._cancellable?.cancel();
        this._entries = [];
    }
}
