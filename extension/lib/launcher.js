// SPDX-License-Identifier: GPL-2.0-or-later
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Pango from 'gi://Pango';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {ensureActorVisibleInScrollView} from 'resource:///org/gnome/shell/misc/animationUtils.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const LATER_DELAY_MS = 80;
const ANIMATION_MS = 120;
const ICON_SIZE = 32;
const WIDTH = 680;
const MAX_HEIGHT_RATIO = 0.6;

export class Launcher {
    constructor(sources) {
        this._sources = sources;
        this._grab = null;
        this._cancellable = null;
        this._laterId = 0;
        this._rows = [];
        this._selected = -1;
        this._userMoved = false;
        this._instant = [];
        this._later = new Map();
        this._build();
    }

    get isOpen() {
        return this._grab !== null;
    }

    _build() {
        // Covers the whole screen, so a click outside the box closes it.
        this._overlay = new St.Widget({reactive: true, visible: false});
        this._overlay.add_constraint(new Clutter.BindConstraint({
            source: global.stage,
            coordinate: Clutter.BindCoordinate.ALL,
        }));
        const outsideClick = new Clutter.ClickGesture();
        outsideClick.connect('may-recognize', () => {
            const {x, y} = outsideClick.get_coords_abs();
            return !this._box.get_transformed_extents().contains_point(
                outsideClick.get_coords_abs()) && x >= 0 && y >= 0;
        });
        outsideClick.connect('recognize', () => this.close());
        this._overlay.add_action(outsideClick);

        this._box = new St.BoxLayout({
            style_class: 'quick-search-box',
            orientation: Clutter.Orientation.VERTICAL,
            reactive: true,
        });
        this._overlay.add_child(this._box);

        this._entry = new St.Entry({
            style_class: 'quick-search-entry',
            hint_text: 'Search apps, files, settings…',
            can_focus: true,
            x_expand: true,
            primary_icon: new St.Icon({
                icon_name: 'edit-find-symbolic',
                style_class: 'quick-search-entry-icon',
            }),
        });
        this._box.add_child(this._entry);

        // Otherwise the text field swallows Enter before our handler sees it.
        this._entry.clutter_text.activatable = false;
        const keys = new Clutter.KeyController();
        keys.connect('key-press', () => this._onKeyPress(keys));
        this._entry.clutter_text.add_action(keys);
        this._entry.clutter_text.connect('text-changed', () => this._onTextChanged());

        this._list = new St.BoxLayout({
            style_class: 'quick-search-list',
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });
        this._scroll = new St.ScrollView({
            style_class: 'quick-search-scroll',
            overlay_scrollbars: true,
            hscrollbar_policy: St.PolicyType.NEVER,
            x_expand: true,
            visible: false,
            child: this._list,
        });
        this._box.add_child(this._scroll);

        Main.layoutManager.uiGroup.add_child(this._overlay);
    }

    toggle() {
        if (this.isOpen)
            this.close();
        else
            this.open();
    }

    open() {
        // Stay out of the way of menus, dialogs and the lock screen.
        if (this.isOpen || Main.sessionMode.isLocked ||
            ![Shell.ActionMode.NORMAL, Shell.ActionMode.OVERVIEW].includes(Main.actionMode))
            return;

        this._sources.prepare();

        const monitor = Main.layoutManager.currentMonitor;
        const {scaleFactor} = St.ThemeContext.get_for_stage(global.stage);
        const width = Math.min(WIDTH * scaleFactor, monitor.width - 32 * scaleFactor);
        this._box.set_width(width);
        this._box.set_position(
            Math.round(monitor.x + (monitor.width - width) / 2),
            Math.round(monitor.y + monitor.height * 0.18));
        this._scroll.style =
            `max-height: ${Math.round(monitor.height * MAX_HEIGHT_RATIO / scaleFactor)}px;`;

        Main.layoutManager.uiGroup.set_child_above_sibling(this._overlay, null);
        this._overlay.remove_all_transitions();
        this._overlay.show();
        // POPUP mode keeps our own shortcut working, so it can close the box.
        this._grab = Main.pushModal(this._overlay, {actionMode: Shell.ActionMode.POPUP});
        this._entry.grab_key_focus();

        this._overlay.opacity = 0;
        this._overlay.ease({
            opacity: 255,
            duration: ANIMATION_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
        });
    }

    close() {
        if (!this.isOpen)
            return;
        this._cancelLater();
        Main.popModal(this._grab);
        this._grab = null;
        this._overlay.ease({
            opacity: 0,
            duration: ANIMATION_MS,
            mode: Clutter.AnimationMode.EASE_OUT_QUAD,
            onStopped: () => {
                if (!this.isOpen) {
                    this._overlay.hide();
                    this._entry.set_text('');
                }
            },
        });
    }

    destroy() {
        this._cancelLater();
        if (this._grab) {
            Main.popModal(this._grab);
            this._grab = null;
        }
        // Finishes a running close animation, which still needs the actors.
        const overlay = this._overlay;
        this._overlay.remove_all_transitions();
        this._rows = [];
        this._overlay = null;
        overlay.destroy();
    }

    _cancelLater() {
        if (this._laterId) {
            GLib.source_remove(this._laterId);
            this._laterId = 0;
        }
        this._cancellable?.cancel();
        this._cancellable = null;
    }

    _onTextChanged() {
        this._cancelLater();
        this._later.clear();
        this._userMoved = false;
        const text = this._entry.get_text();
        this._instant = this._sources.searchNow(text);
        this._web = this._sources.webGroup(text);
        this._render();

        if (!this.isOpen || !text.trim())
            return;
        this._laterId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, LATER_DELAY_MS, () => {
            this._laterId = 0;
            this._cancellable = new Gio.Cancellable();
            this._sources.searchLater(text, this._cancellable, (index, group) => {
                this._later.set(index, group);
                this._render();
            });
            return GLib.SOURCE_REMOVE;
        });
    }

    _render() {
        const keepKey = this._userMoved ? this._rows[this._selected]?.result.key : null;
        const later = [...this._later].sort(([a], [b]) => a - b).map(([, group]) => group);
        const groups = [...this._instant, ...later];
        if (this._web)
            groups.push(this._web);

        this._list.destroy_all_children();
        this._rows = [];
        this._selected = -1;

        const seen = new Set();
        for (const group of groups) {
            const results = group.results
                .filter(({key}) => !seen.has(key))
                .slice(0, group.limit ?? group.results.length);
            if (results.length === 0)
                continue;
            this._list.add_child(new St.Label({
                text: group.title,
                style_class: 'quick-search-heading',
            }));
            for (const result of results) {
                seen.add(result.key);
                this._addRow(result);
            }
        }

        this._scroll.visible = this._rows.length > 0;
        const kept = keepKey ? this._rows.findIndex(({result}) => result.key === keepKey) : -1;
        this._select(Math.max(kept, 0), kept > 0);
        if (kept <= 0)
            this._scroll.vadjustment.value = 0;
    }

    _addRow(result) {
        const content = new St.BoxLayout({style_class: 'quick-search-row-content', x_expand: true});
        const icon = result.icon(ICON_SIZE);
        if (icon)
            content.add_child(icon);

        const text = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
        });
        const title = new St.Label({text: result.title, style_class: 'quick-search-title'});
        title.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
        text.add_child(title);
        if (result.subtitle) {
            const subtitle = new St.Label({
                text: result.subtitle,
                style_class: 'quick-search-subtitle',
            });
            subtitle.clutter_text.ellipsize = Pango.EllipsizeMode.MIDDLE;
            text.add_child(subtitle);
        }
        content.add_child(text);

        const actor = new St.Button({
            style_class: 'quick-search-row',
            child: content,
            x_expand: true,
            accessible_name: result.title,
        });
        actor.connect('clicked', () => this._activate(result));
        this._list.add_child(actor);
        this._rows.push({actor, result});
    }

    _select(index, scroll = true) {
        this._rows[this._selected]?.actor.remove_style_pseudo_class('selected');
        this._selected = this._rows.length > 0 ? index : -1;
        const row = this._rows[this._selected];
        if (!row)
            return;
        row.actor.add_style_pseudo_class('selected');
        if (scroll)
            ensureActorVisibleInScrollView(this._scroll, row.actor);
    }

    _move(step) {
        const count = this._rows.length;
        if (count === 0)
            return;
        this._userMoved = true;
        this._select((this._selected + step + count) % count);
    }

    _activate(result, reveal = false) {
        // Close first: releasing the grab lets the new window take focus.
        this.close();
        try {
            if (reveal && result.reveal)
                result.reveal();
            else
                result.activate();
        } catch (e) {
            Main.notifyError('Quick Search could not open this', e.message);
        }
    }

    _onKeyPress(keys) {
        const [, symbol] = keys.get_key();
        const [, pressed] = keys.get_state();
        const ctrl = (pressed & Clutter.ModifierType.CONTROL_MASK) !== 0;
        const current = this._rows[this._selected]?.result;

        switch (symbol) {
        case Clutter.KEY_Escape:
            // First press clears the text, second press closes.
            if (this._entry.get_text())
                this._entry.set_text('');
            else
                this.close();
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Down:
        case Clutter.KEY_Tab:
            this._move(1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Up:
        case Clutter.KEY_ISO_Left_Tab:
            this._move(-1);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_Return:
        case Clutter.KEY_KP_Enter:
        case Clutter.KEY_ISO_Enter:
            if (current)
                this._activate(current, ctrl);
            return Clutter.EVENT_STOP;
        case Clutter.KEY_c:
            // Ctrl+C copies the result, unless text is selected in the box.
            if (ctrl && current?.copy && !this._entry.clutter_text.get_selection()) {
                St.Clipboard.get_default().set_text(St.ClipboardType.CLIPBOARD, current.copy);
                this.close();
                return Clutter.EVENT_STOP;
            }
        }
        return Clutter.EVENT_PROPAGATE;
    }
}
