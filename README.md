# Desktop Icons (Windows Style) for GNOME Shell

A native GNOME Shell 51 extension that brings familiar Windows-style desktop icons to GNOME — built directly on GNOME Shell's `St`/`Clutter` layer without detached background windows or Wayland placement hacks.

## Features

### View & Layout
- **Icon sizes**: Small, Medium, Large, or Custom pixel size, plus configurable label font size, max lines, and grid spacing.
- **Drag & drop on grid**: Move single or multi-selected icons freely across one or all monitors (respecting panels and docks via work areas), with **Align icons to grid**, **Auto arrange icons**, and persistent icon positions.
- **Rubber-band (lasso) selection**: Drag on empty desktop space to select multiple icons at once, plus `Ctrl+Click` and `Shift+Click`.
- **Drop targets**: Drop files onto folders (hold `Ctrl` to copy), **Trash**, **Home**, mounted drives, or trusted `.desktop` application launchers.
- **Thumbnails & badges**: Async image thumbnails, shortcut/symlink emblems, and Trash item count badge.
- **Smart icon resolution**: Resolves `.desktop` icons including user `hicolor`, Steam, Flatpak, and pixmap icons reliably even when `icon-theme.cache` is stale.
- **System icons** (each toggleable in Settings):
  - **This PC**: Opens a native GTK4/Libadwaita window displaying quick folders, mounted drives with color-coded storage bars (blue/amber/red), unmounted partitions with one-click *Mount & Open*, active network shares (`smb://`, `sftp://`, `nfs`, `davs://`, etc.), saved network bookmarks, and an inline *Connect to Network Drive* bar.
  - **Home**
  - **Trash** (dynamic empty/full icon + item count + Empty Trash)
  - **Mounted Drives / Removable Media** (with Eject / Unmount)

### Right-Click Context Menus
- **Desktop menu**:
  - *View* (Large / Medium / Small icons, Auto arrange, Align to grid, Show desktop icons, Show hidden files)
  - *Sort by* (Name, Size, Item type, Date modified, Ascending/Descending, Folders first)
  - *Refresh* (`F5`) & *Paste* (`Ctrl+V`, interoperates with GNOME Files / Nautilus)
  - *New* (Folder, Text Document, Markdown Document, searchable Application Shortcut picker, Web Link, plus user templates from `~/Templates`)
  - *Open in Files*, *Open in Terminal* (auto-detects Ptyxis, GNOME Console, GNOME Terminal, Kitty, Alacritty, Konsole, Foot, WezTerm, etc., or a custom command)
  - *Display Settings*, *Change Background…*, and *Desktop Icons Settings…*
- **Icon menu**:
  - *Open*, *Open With…*, *Open in Terminal* (for folders), *Allow Launching* (`.desktop`), *Run as Program*
  - *Cut*, *Copy*, *Copy Path*, *Duplicate*, *Create Shortcut (Link)*
  - *Compress to ZIP…* and *Extract Here* (`.zip`, `.tar.*`, `.7z`, `.rar`)
  - *Rename…* (`F2`), *Move to Trash* (`Del`), *Delete Permanently…* (`Shift+Del`)
  - *Properties* (`Alt+Enter`) with live async folder size calculation and executable permission toggle

### Keyboard Shortcuts
| Shortcut | Action |
| --- | --- |
| `Arrow keys` (+ `Shift`) | Navigate between icons spatially (and extend selection) |
| `Enter` | Open selected item(s) |
| `F2` | Rename selected item (pre-selects filename stem without extension) |
| `Delete` | Move selected item(s) to Trash |
| `Shift+Delete` | Delete permanently (with confirmation) |
| `Ctrl+A` | Select all icons |
| `Ctrl+C` / `Ctrl+X` / `Ctrl+V` | Copy / Cut / Paste files (synced with GNOME Files) |
| `Ctrl+Shift+N` | Create new folder |
| `F5` | Refresh desktop |
| `Alt+Enter` | Open Properties dialog |
| `Type letters` | Type-ahead jump to matching icon |

## Requirements
- GNOME Shell 51
- `glib-compile-schemas` (for installing from source)
- Optional: `zip` / `unzip` / `tar` / `7z` for archive actions, `gnome-disks` for Manage Disks in *This PC*

## Installation

```bash
git clone https://github.com/PalmTheFirst/desktop-icons-win.git
cd desktop-icons-win
chmod +x install.sh
./install.sh
```

On Wayland, log out and log back in so GNOME Shell discovers the newly installed extension, then enable it:

```bash
gnome-extensions enable desktop-icons-win@gnome-extensions.org
```

To open the preferences window, right-click the desktop and choose **Desktop Icons Settings…**, or run:

```bash
gnome-extensions prefs desktop-icons-win@gnome-extensions.org
```

## Development & Testing

```bash
glib-compile-schemas --strict schemas
gjs -m tests/smoke_test.mjs
```

## License

This project is licensed under the **GNU General Public License v3.0 or later (GPL-3.0-or-later)**. See [LICENSE](LICENSE) for the full license text.
