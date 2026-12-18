// SPDX-License-Identifier: GPL-2.0-or-later
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

// GNOME's own shortcut lists, checked for clashes.
const KEYBINDING_SCHEMAS = [
    'org.gnome.desktop.wm.keybindings',
    'org.gnome.shell.keybindings',
    'org.gnome.mutter.keybindings',
    'org.gnome.mutter.wayland.keybindings',
    'org.gnome.settings-daemon.plugins.media-keys',
];
const GLOBAL_SHORTCUTS_SCHEMA = 'org.gnome.settings-daemon.global-shortcuts';
const GLOBAL_SHORTCUTS_APP_SCHEMA = `${GLOBAL_SHORTCUTS_SCHEMA}.application`;
const GLOBAL_SHORTCUTS_PATH = '/org/gnome/settings-daemon/global-shortcuts';

/** Turn "<Super>space" into a comparable "keyval:modifiers" string. */
function normalize(accelerator) {
    const [ok, key, mods] = Gtk.accelerator_parse(accelerator);
    return ok && key !== 0 ? `${key}:${mods}` : null;
}

function lookupSchema(id) {
    return Gio.SettingsSchemaSource.get_default()?.lookup(id, true) ?? null;
}

/** Names of whatever else in GNOME uses this shortcut. */
function findClashes(accelerator) {
    const wanted = normalize(accelerator);
    if (!wanted)
        return [];
    const uses = new Set();

    for (const id of KEYBINDING_SCHEMAS) {
        const schema = lookupSchema(id);
        if (!schema)
            continue;
        const settings = new Gio.Settings({settings_schema: schema});
        for (const name of schema.list_keys()) {
            const key = schema.get_key(name);
            if (key.get_value_type().dup_string() !== 'as')
                continue;
            if (settings.get_strv(name).some(value => normalize(value) === wanted))
                uses.add(key.get_summary() || name);
        }
    }

    // Shortcuts that apps registered through the desktop portal, such as
    // Claude's Quick Entry. They take the key before extensions do.
    const appSchema = lookupSchema(GLOBAL_SHORTCUTS_APP_SCHEMA);
    if (lookupSchema(GLOBAL_SHORTCUTS_SCHEMA) && appSchema?.has_key('shortcuts')) {
        const apps = new Gio.Settings({schema_id: GLOBAL_SHORTCUTS_SCHEMA});
        for (const appId of apps.get_strv('applications')) {
            const settings = new Gio.Settings({
                settings_schema: appSchema,
                path: `${GLOBAL_SHORTCUTS_PATH}/${appId}/`,
            });
            for (const [, options] of settings.get_value('shortcuts').recursiveUnpack()) {
                if ((options.shortcuts ?? []).some(value => normalize(value) === wanted)) {
                    const app = GioUnix.DesktopAppInfo.new(`${appId}.desktop`);
                    uses.add(app?.get_name() ?? appId);
                }
            }
        }
    }
    return [...uses];
}

const isFunctionKey = keyval => keyval >= Gdk.KEY_F1 && keyval <= Gdk.KEY_F35;

/** Asks for a key combination and returns it through onDone. */
function recordShortcut(parent, onDone) {
    const label = new Adw.ShortcutLabel({
        accelerator: '',
        disabled_text: 'New shortcut…',
        halign: Gtk.Align.CENTER,
    });
    const hint = new Gtk.Label({
        label: 'Press Esc to cancel or Backspace to turn the shortcut off.',
        wrap: true,
        justify: Gtk.Justification.CENTER,
        css_classes: ['dim-label'],
    });
    const box = new Gtk.Box({
        orientation: Gtk.Orientation.VERTICAL,
        spacing: 18,
        margin_top: 24,
        margin_bottom: 24,
        margin_start: 24,
        margin_end: 24,
    });
    box.append(new Gtk.Label({
        label: 'Press the keys for opening Quick Search',
        wrap: true,
        css_classes: ['title-4'],
    }));
    box.append(label);
    box.append(hint);

    const toolbar = new Adw.ToolbarView({content: box});
    toolbar.add_top_bar(new Adw.HeaderBar());
    const dialog = new Adw.Dialog({
        title: 'Set Shortcut',
        content_width: 400,
        child: toolbar,
    });

    // Without this the shell would act on keys such as Super+Space itself.
    // GNOME may ask once whether this window is allowed to do that.
    let surface = null;
    dialog.connect('map', () => {
        surface = dialog.get_native()?.get_surface() ?? null;
        surface?.inhibit_system_shortcuts?.(null);
    });
    dialog.connect('closed', () => surface?.restore_system_shortcuts?.());

    const keys = new Gtk.EventControllerKey({propagation_phase: Gtk.PropagationPhase.CAPTURE});
    keys.connect('key-pressed', (_controller, keyval, keycode, state) => {
        const mods = state & Gtk.accelerator_get_default_mod_mask();
        const key = Gdk.keyval_to_lower(keyval);

        if (mods === 0 && key === Gdk.KEY_Escape) {
            dialog.close();
            return Gdk.EVENT_STOP;
        }
        if (mods === 0 && key === Gdk.KEY_BackSpace) {
            onDone(null);
            dialog.close();
            return Gdk.EVENT_STOP;
        }
        // Wait for a real key; a modifier on its own is not a shortcut.
        if (!Gtk.accelerator_valid(key, mods))
            return Gdk.EVENT_STOP;
        if (mods === 0 && !isFunctionKey(key)) {
            label.accelerator = Gtk.accelerator_name(key, mods);
            hint.label = 'Add Ctrl, Alt or Super, so typing that key still works.';
            hint.add_css_class('error');
            return Gdk.EVENT_STOP;
        }

        onDone(Gtk.accelerator_name_with_keycode(null, key, keycode, mods));
        dialog.close();
        return Gdk.EVENT_STOP;
    });
    dialog.add_controller(keys);
    dialog.present(parent);
}

/** A comma separated text row bound to a list setting. */
function listRow(settings, key, title) {
    const row = new Adw.EntryRow({title, show_apply_button: true});
    const load = () => {
        row.text = settings.get_strv(key).join(', ');
    };
    load();
    row.connect('apply', () => {
        settings.set_strv(key, row.text.split(',').map(item => item.trim()).filter(Boolean));
    });
    return {row, load};
}

export default class QuickSearchPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(620, 640);

        const page = new Adw.PreferencesPage({
            title: 'General',
            icon_name: 'preferences-system-search-symbolic',
        });
        window.add(page);

        page.add(this._shortcutGroup(window, settings));

        const search = new Adw.PreferencesGroup({title: 'Search'});
        page.add(search);

        const contents = new Adw.SwitchRow({
            title: 'Search inside files',
            subtitle: 'Text files and documents, as well as their names',
        });
        settings.bind('search-contents', contents, 'active', Gio.SettingsBindFlags.DEFAULT);
        search.add(contents);
        for (const [key, title] of [['search-roots', 'Folders to search'],
            ['excluded-names', 'Folder names to skip']]) {
            const {row, load} = listRow(settings, key, title);
            search.add(row);
            this._watch(window, settings, `changed::${key}`, load);
        }

        const web = new Adw.PreferencesGroup({
            title: 'Web Search',
            description: 'Use %s where the search text goes. Leave empty to hide web search.',
        });
        page.add(web);
        const url = new Adw.EntryRow({title: 'Search address', show_apply_button: true});
        url.text = settings.get_string('web-search-url');
        const validate = () => {
            const ok = url.text === '' || /^https?:\/\/\S*%s/.test(url.text);
            if (ok)
                url.remove_css_class('error');
            else
                url.add_css_class('error');
            return ok;
        };
        url.connect('changed', validate);
        url.connect('apply', () => {
            if (validate())
                settings.set_string('web-search-url', url.text);
        });
        web.add(url);
    }

    _shortcutGroup(window, settings) {
        const group = new Adw.PreferencesGroup({title: 'Shortcut'});
        const label = new Adw.ShortcutLabel({
            disabled_text: 'Off',
            valign: Gtk.Align.CENTER,
        });
        const reset = new Gtk.Button({
            icon_name: 'edit-undo-symbolic',
            tooltip_text: 'Restore the default shortcut',
            valign: Gtk.Align.CENTER,
            css_classes: ['flat'],
        });
        const row = new Adw.ActionRow({
            title: 'Open Quick Search',
            activatable: true,
        });
        row.add_suffix(label);
        row.add_suffix(reset);
        group.add(row);

        const update = () => {
            const accelerator = settings.get_strv('toggle-shortcut')[0] ?? '';
            label.accelerator = accelerator;
            reset.visible = settings.get_user_value('toggle-shortcut') !== null;
            const clashes = accelerator ? findClashes(accelerator) : [];
            row.subtitle = clashes.length > 0
                ? `Also used by ${clashes.join(', ')}. That may open instead.`
                : '';
            if (clashes.length > 0)
                row.add_css_class('warning');
            else
                row.remove_css_class('warning');
        };
        update();
        this._watch(window, settings, 'changed::toggle-shortcut', update);

        row.connect('activated', () => recordShortcut(window, accelerator =>
            settings.set_strv('toggle-shortcut', accelerator ? [accelerator] : [])));
        reset.connect('clicked', () => settings.reset('toggle-shortcut'));

        // Keep the subtitle right when another app takes the same keys.
        if (lookupSchema(GLOBAL_SHORTCUTS_SCHEMA)) {
            const apps = new Gio.Settings({schema_id: GLOBAL_SHORTCUTS_SCHEMA});
            this._watch(window, apps, 'changed', update);
        }
        return group;
    }

    /** Connect a settings signal for as long as the window is open. */
    _watch(window, settings, signal, callback) {
        const id = settings.connect(signal, callback);
        window.connect('close-request', () => {
            settings.disconnect(id);
            return false;
        });
    }
}
