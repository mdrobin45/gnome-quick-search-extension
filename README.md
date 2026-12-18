# Quick Search

A Spotlight-style search box for GNOME Shell 51. Press **Super+Alt+Space** and type.

It finds apps, open windows, system actions (lock, suspend…), files and folders,
text inside files, Settings panels and other apps' search results, does
arithmetic, and offers a web search.

| Key | Action |
| --- | --- |
| Enter | Open the selected result (copies a calculator answer) |
| Ctrl+Enter | Show the file in the file manager |
| Ctrl+C | Copy the file's path |
| Up / Down / Tab | Move the selection |
| Esc | Clear the text, then close |

## Install

From [extensions.gnome.org](https://extensions.gnome.org) or Extension Manager once it is published, or from this repository:

```bash
./install.sh
```

Log out and back in (Wayland cannot load new extensions while running), then:

```bash
gnome-extensions enable quick-search@mdrobin45.github.io
```

Updating works the same way: run `install.sh`, then log out and in.

## Settings

Open **Preferences** for Quick Search in Extension Manager (or run
`gnome-extensions prefs quick-search@mdrobin45.github.io`). Click the shortcut
row and press the new keys; Backspace turns the shortcut off. The window warns
when GNOME or another app already uses those keys.

The first time you record a shortcut, GNOME asks whether the Extensions app may
capture shortcuts. Allow it, or keys like Super+Space go to GNOME instead.

To use **Super+Space** like macOS, also take it away from keyboard layout
switching (the layout key and Super+Shift+Space keep working):

```bash
gsettings set org.gnome.desktop.wm.keybindings switch-input-source "['XF86Keyboard']"
```

Every setting can also be changed with `gsettings`:

| Key | Default | Meaning |
| --- | --- | --- |
| `toggle-shortcut` | `['<Super><Alt>space']` | Opens and closes the box |
| `search-roots` | `['~']` | Folders to index |
| `excluded-names` | `node_modules`, `vendor`, `target`, … | Folder names to skip |
| `search-contents` | `true` | Search inside files |
| `web-search-url` | DuckDuckGo | `%s` is the query; empty turns it off |

## How it works

- File names are kept in memory. `find` rebuilds the list in the background when
  the box opens, if it is more than 10 seconds old. Hidden folders are skipped.
- Text inside files comes from two places: GNOME's LocalSearch index (PDFs,
  office documents) and a direct `grep` of visible text files up to 1 MB, because
  LocalSearch ignores git projects.
- Typing sends nothing to the web; a web search runs only when you choose that row.
  Other apps' search providers receive the text, as they do in the GNOME overview.

Run the unit tests with `gjs -m tests/unit.js`.

## License

GPL-2.0-or-later. See [LICENSE](LICENSE).
