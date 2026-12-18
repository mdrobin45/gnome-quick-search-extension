// SPDX-License-Identifier: GPL-2.0-or-later
import Meta from 'gi://Meta';
import Shell from 'gi://Shell';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {Launcher} from './lib/launcher.js';
import {Sources} from './lib/sources.js';

export default class QuickSearchExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._sources = new Sources(this._settings);
        this._launcher = new Launcher(this._sources);
        // Build the file index now, so the first search already has it.
        this._sources.files.refresh().catch(logError);

        Main.wm.addKeybinding('toggle-shortcut', this._settings,
            Meta.KeyBindingFlags.IGNORE_AUTOREPEAT,
            Shell.ActionMode.NORMAL | Shell.ActionMode.OVERVIEW | Shell.ActionMode.POPUP,
            () => this._launcher.toggle());
    }

    disable() {
        Main.wm.removeKeybinding('toggle-shortcut');
        this._launcher.destroy();
        this._launcher = null;
        this._sources.destroy();
        this._sources = null;
        this._settings = null;
    }
}
