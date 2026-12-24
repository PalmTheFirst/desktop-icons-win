#!/usr/bin/env gjs -m
// Native GTK4 + Libadwaita "This PC" window — Windows Explorer style drives, space bars & network shares.
import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Gtk from 'gi://Gtk?version=4.0';
import System from 'system';

import {formatFileSize} from './lib/constants.js';
import {
    ejectOrUnmountMount,
    openDisksUtility,
    openInTerminal,
    openOtherLocationsInFiles,
} from './lib/fileOperations.js';
import {_, format} from './lib/i18n.js';
import {collectStorageSnapshot} from './lib/storageInfo.js';

const APP_ID = 'org.gnome.shell.extensions.desktop_icons_win.ThisPC';

const WINDOW_CSS = `
.this-pc-section-title {
    font-size: 13pt;
    font-weight: 700;
    margin-top: 8px;
    margin-bottom: 6px;
}

.this-pc-card {
    background-color: alpha(@window_fg_color, 0.055);
    border: 1px solid alpha(@window_fg_color, 0.11);
    border-radius: 12px;
    padding: 12px 14px;
    transition: background-color 120ms ease, border-color 120ms ease;
}

.this-pc-card:hover {
    background-color: alpha(@accent_bg_color, 0.14);
    border-color: alpha(@accent_bg_color, 0.45);
}

.this-pc-folder-card {
    background-color: alpha(@window_fg_color, 0.045);
    border: 1px solid alpha(@window_fg_color, 0.10);
    border-radius: 10px;
    padding: 10px 14px;
    transition: background-color 120ms ease, border-color 120ms ease;
}

.this-pc-folder-card:hover {
    background-color: alpha(@accent_bg_color, 0.14);
    border-color: alpha(@accent_bg_color, 0.45);
}

.this-pc-drive-title {
    font-size: 11pt;
    font-weight: 700;
}

.this-pc-drive-subtitle {
    font-size: 9pt;
    opacity: 0.72;
}

.this-pc-fs-badge {
    font-size: 8.5pt;
    font-weight: 600;
    padding: 2px 7px;
    border-radius: 99px;
    background-color: alpha(@window_fg_color, 0.10);
    opacity: 0.85;
}

.this-pc-space-bar trough {
    min-height: 11px;
    border-radius: 6px;
    background-color: alpha(@window_fg_color, 0.14);
}

.this-pc-space-bar progress {
    min-height: 11px;
    border-radius: 6px;
    background-color: #3584e4;
}

.this-pc-space-bar.warning progress {
    background-color: #e5a50a;
}

.this-pc-space-bar.critical progress {
    background-color: #e01b24;
}

.this-pc-connect-box {
    background-color: alpha(@window_fg_color, 0.04);
    border: 1px solid alpha(@window_fg_color, 0.10);
    border-radius: 12px;
    padding: 12px 14px;
}

.this-pc-status-bar {
    padding: 8px 18px;
    border-top: 1px solid alpha(@window_fg_color, 0.10);
    font-size: 9.5pt;
    opacity: 0.82;
}
`;

function launchUri(uri) {
    if (!uri)
        return;
    Gio.AppInfo.launch_default_for_uri(uri, null);
}

class ThisPcApp {
    constructor() {
        this._app = new Adw.Application({
            application_id: APP_ID,
            flags: Gio.ApplicationFlags.FLAGS_NONE,
        });
        this._window = null;
        this._volumeMonitor = null;
        this._refreshTimerId = 0;

        this._app.connect('activate', () => this._onActivate());
        this._app.connect('shutdown', () => this._onShutdown());
    }

    run(argv) {
        return this._app.run(argv);
    }

    _onActivate() {
        if (this._window) {
            this._window.present();
            this._refreshContent();
            return;
        }

        const provider = new Gtk.CssProvider();
        provider.load_from_string(WINDOW_CSS);
        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(),
            provider,
            Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION
        );

        this._window = new Adw.ApplicationWindow({
            application: this._app,
            title: _('This PC'),
            default_width: 880,
            default_height: 660,
        });

        const toolbarView = new Adw.ToolbarView();
        this._window.set_content(toolbarView);

        // HeaderBar
        const headerBar = new Adw.HeaderBar();
        const titleWidget = new Adw.WindowTitle({
            title: _('This PC'),
            subtitle: GLib.get_host_name(),
        });
        headerBar.set_title_widget(titleWidget);

        const refreshBtn = new Gtk.Button({
            icon_name: 'view-refresh-symbolic',
            tooltip_text: `${_('Refresh')} (F5)`,
        });
        refreshBtn.connect('clicked', () => this._refreshContent());
        headerBar.pack_start(refreshBtn);

        const otherLocBtn = new Gtk.Button({
            label: _('Other Locations…'),
            tooltip_text: _('Open in Files (Other Locations)'),
        });
        otherLocBtn.connect('clicked', () => openOtherLocationsInFiles());
        headerBar.pack_end(otherLocBtn);

        if (GLib.find_program_in_path('gnome-disks')) {
            const disksBtn = new Gtk.Button({
                icon_name: 'drive-harddisk-symbolic',
                tooltip_text: _('Manage Disks'),
            });
            disksBtn.connect('clicked', () => openDisksUtility());
            headerBar.pack_end(disksBtn);
        }

        toolbarView.add_top_bar(headerBar);

        // Main scrollable content
        this._toastOverlay = new Adw.ToastOverlay();
        const scrolled = new Gtk.ScrolledWindow({
            hscrollbar_policy: Gtk.PolicyType.NEVER,
            vscrollbar_policy: Gtk.PolicyType.AUTOMATIC,
            vexpand: true,
        });
        this._toastOverlay.set_child(scrolled);
        toolbarView.set_content(this._toastOverlay);

        const clamp = new Adw.Clamp({
            maximum_size: 1080,
            tightening_threshold: 700,
            margin_top: 14,
            margin_bottom: 18,
            margin_start: 20,
            margin_end: 20,
        });
        scrolled.set_child(clamp);

        this._contentBox = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 14,
        });
        clamp.set_child(this._contentBox);

        // Bottom status bar
        this._statusLabel = new Gtk.Label({
            xalign: 0,
            ellipsize: 3, // Pango.EllipsizeMode.END
            css_classes: ['this-pc-status-bar'],
        });
        toolbarView.add_bottom_bar(this._statusLabel);

        // Keyboard shortcuts (F5 / Ctrl+R refresh, Escape close)
        const keyCtrl = new Gtk.EventControllerKey();
        keyCtrl.connect('key-pressed', (_ctrl, keyval, _keycode, state) => {
            const ctrlPressed = Boolean(state & Gdk.ModifierType.CONTROL_MASK);
            if (keyval === Gdk.KEY_F5 || (ctrlPressed && (keyval === Gdk.KEY_r || keyval === Gdk.KEY_R))) {
                this._refreshContent();
                return true;
            }
            if (keyval === Gdk.KEY_Escape) {
                this._window.close();
                return true;
            }
            return false;
        });
        this._window.add_controller(keyCtrl);

        // Watch live mounts & volumes
        this._volumeMonitor = Gio.VolumeMonitor.get();
        const scheduleRefresh = () => this._scheduleRefresh();
        for (const sig of ['mount-added', 'mount-removed', 'mount-changed', 'volume-added', 'volume-removed', 'volume-changed'])
            this._volumeMonitor.connect(sig, scheduleRefresh);

        this._refreshContent();
        this._window.present();
    }

    _scheduleRefresh() {
        if (this._refreshTimerId) {
            GLib.source_remove(this._refreshTimerId);
            this._refreshTimerId = 0;
        }
        this._refreshTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 250, () => {
            this._refreshTimerId = 0;
            this._refreshContent();
            return GLib.SOURCE_REMOVE;
        });
    }

    _showToast(message) {
        if (this._toastOverlay)
            this._toastOverlay.add_toast(new Adw.Toast({title: message, timeout: 3}));
    }

    _clearBox(box) {
        let child = box.get_first_child();
        while (child) {
            const next = child.get_next_sibling();
            box.remove(child);
            child = next;
        }
    }

    _refreshContent() {
        if (!this._contentBox)
            return;

        this._clearBox(this._contentBox);
        const snapshot = collectStorageSnapshot(this._volumeMonitor);

        // ============================================================
        // Section 1: Folders
        // ============================================================
        if (snapshot.folders.length > 0) {
            this._contentBox.append(this._makeSectionHeader(`${_('Folders')} (${snapshot.folders.length})`));

            const folderFlow = new Gtk.FlowBox({
                homogeneous: true,
                selection_mode: Gtk.SelectionMode.NONE,
                max_children_per_line: 4,
                min_children_per_line: 2,
                row_spacing: 10,
                column_spacing: 10,
            });

            for (const folder of snapshot.folders)
                folderFlow.append(this._buildFolderCard(folder));

            this._contentBox.append(folderFlow);
        }

        // ============================================================
        // Section 2: Devices and Drives
        // ============================================================
        const totalDriveCount = snapshot.localDrives.length + snapshot.unmountedVolumes.length;
        this._contentBox.append(this._makeSectionHeader(`${_('Devices and Drives')} (${totalDriveCount})`));

        const drivesFlow = new Gtk.FlowBox({
            homogeneous: true,
            selection_mode: Gtk.SelectionMode.NONE,
            max_children_per_line: 2,
            min_children_per_line: 1,
            row_spacing: 12,
            column_spacing: 12,
        });

        for (const drive of snapshot.localDrives)
            drivesFlow.append(this._buildMountedDriveCard(drive, false));

        for (const vol of snapshot.unmountedVolumes)
            drivesFlow.append(this._buildUnmountedVolumeCard(vol));

        this._contentBox.append(drivesFlow);

        // ============================================================
        // Section 3: Network Locations
        // ============================================================
        this._contentBox.append(this._makeSectionHeader(`${_('Network Locations')} (${snapshot.networkLocations.length})`));

        if (snapshot.networkLocations.length > 0) {
            const netFlow = new Gtk.FlowBox({
                homogeneous: true,
                selection_mode: Gtk.SelectionMode.NONE,
                max_children_per_line: 2,
                min_children_per_line: 1,
                row_spacing: 12,
                column_spacing: 12,
            });

            for (const net of snapshot.networkLocations)
                netFlow.append(this._buildMountedDriveCard(net, true));

            this._contentBox.append(netFlow);
        } else {
            const emptyLabel = new Gtk.Label({
                label: _('No network drives connected yet.'),
                xalign: 0,
                css_classes: ['dim-label'],
            });
            this._contentBox.append(emptyLabel);
        }

        // Inline "Connect to Network Drive" bar
        this._contentBox.append(this._buildConnectNetworkBar());

        // Bottom Status Bar
        const s = snapshot.summary;
        this._statusLabel.set_text(
            `${s.hostname}  •  ${s.osName}  •  ${_('Memory')}: ${s.memoryText}  •  ${_('Free Storage')}: ${s.freeStorageText} / ${s.totalStorageText}`
        );
    }

    _makeSectionHeader(text) {
        return new Gtk.Label({
            label: text,
            xalign: 0,
            css_classes: ['this-pc-section-title'],
        });
    }

    _buildFolderCard(folder) {
        const inner = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 10,
        });
        inner.append(new Gtk.Image({
            icon_name: folder.iconName,
            pixel_size: 28,
        }));
        const label = new Gtk.Label({
            label: folder.name,
            xalign: 0,
            hexpand: true,
            ellipsize: 3,
        });
        inner.append(label);

        const btn = new Gtk.Button({
            child: inner,
            css_classes: ['flat', 'this-pc-folder-card'],
            tooltip_text: folder.path,
        });
        btn.connect('clicked', () => launchUri(folder.uri));
        return btn;
    }

    _buildMountedDriveCard(drive, isNetwork) {
        const card = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 14,
            css_classes: ['this-pc-card'],
        });

        // Drive icon
        const icon = new Gtk.Image({
            gicon: drive.gicon,
            pixel_size: 48,
            valign: Gtk.Align.CENTER,
        });
        card.append(icon);

        // Info column
        const infoCol = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });

        // Top row: Name + FS badge
        const titleRow = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
        });
        const nameLabel = new Gtk.Label({
            label: drive.name,
            xalign: 0,
            hexpand: true,
            ellipsize: 3,
            css_classes: ['this-pc-drive-title'],
        });
        titleRow.append(nameLabel);

        if (drive.fsType) {
            const badge = new Gtk.Label({
                label: drive.fsType.toUpperCase(),
                css_classes: ['this-pc-fs-badge'],
                valign: Gtk.Align.CENTER,
            });
            titleRow.append(badge);
        }
        infoCol.append(titleRow);

        // Subtitle (mount path or URI)
        const subLabel = new Gtk.Label({
            label: drive.subtitle || '',
            xalign: 0,
            ellipsize: 3,
            css_classes: ['this-pc-drive-subtitle'],
        });
        infoCol.append(subLabel);

        // Storage bar (Windows-style blue/amber/red!)
        if (drive.space) {
            const fraction = Math.max(0, Math.min(1, drive.space.usedPercent / 100));
            const barClasses = ['this-pc-space-bar'];
            if (drive.space.usedPercent >= 90)
                barClasses.push('critical');
            else if (drive.space.usedPercent >= 75)
                barClasses.push('warning');

            const bar = new Gtk.ProgressBar({
                fraction,
                css_classes: barClasses,
                margin_top: 2,
                margin_bottom: 2,
            });
            infoCol.append(bar);

            const spaceText = format(
                '%s free of %s',
                formatFileSize(drive.space.freeBytes),
                formatFileSize(drive.space.totalBytes)
            );
            const pctText = format('%d%% used', drive.space.usedPercent);
            const spaceLabel = new Gtk.Label({
                label: `${spaceText}  •  ${pctText}`,
                xalign: 0,
                ellipsize: 3,
                css_classes: ['this-pc-drive-subtitle'],
            });
            infoCol.append(spaceLabel);
        } else {
            const hint = drive.isBookmarkOnly
                ? _('Saved Network Bookmark')
                : _('Space unavailable');
            infoCol.append(new Gtk.Label({
                label: hint,
                xalign: 0,
                css_classes: ['this-pc-drive-subtitle'],
            }));
        }

        card.append(infoCol);

        // Action buttons column
        const actionsCol = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            valign: Gtk.Align.CENTER,
        });

        const openBtn = new Gtk.Button({
            icon_name: 'folder-open-symbolic',
            tooltip_text: isNetwork && drive.isBookmarkOnly ? _('Connect') : _('Open'),
            css_classes: ['flat'],
        });
        openBtn.connect('clicked', () => {
            if (isNetwork && drive.isBookmarkOnly)
                this._connectToUri(drive.uri);
            else
                launchUri(drive.uri);
        });
        actionsCol.append(openBtn);

        if (drive.path) {
            const termBtn = new Gtk.Button({
                icon_name: 'utilities-terminal-symbolic',
                tooltip_text: _('Open in Terminal'),
                css_classes: ['flat'],
            });
            termBtn.connect('clicked', () => openInTerminal(drive.path));
            actionsCol.append(termBtn);
        }

        if (drive.mount && (drive.canEject || drive.canUnmount)) {
            const ejectBtn = new Gtk.Button({
                icon_name: drive.canEject ? 'media-eject-symbolic' : 'window-close-symbolic',
                tooltip_text: drive.canEject ? _('Eject') : _('Unmount'),
                css_classes: ['flat'],
            });
            ejectBtn.connect('clicked', async () => {
                try {
                    await ejectOrUnmountMount(drive.mount);
                    this._scheduleRefresh();
                } catch (e) {
                    this._showToast(`${_('Operation failed')}: ${e.message}`);
                }
            });
            actionsCol.append(ejectBtn);
        }

        card.append(actionsCol);

        // Make clicking the info area open the drive directly
        const click = new Gtk.GestureClick({button: Gdk.BUTTON_PRIMARY});
        click.connect('released', () => {
            if (isNetwork && drive.isBookmarkOnly)
                this._connectToUri(drive.uri);
            else
                launchUri(drive.uri);
        });
        infoCol.add_controller(click);

        const iconClick = new Gtk.GestureClick({button: Gdk.BUTTON_PRIMARY});
        iconClick.connect('released', () => {
            if (isNetwork && drive.isBookmarkOnly)
                this._connectToUri(drive.uri);
            else
                launchUri(drive.uri);
        });
        icon.add_controller(iconClick);

        return card;
    }

    _buildUnmountedVolumeCard(volEntry) {
        const card = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 14,
            css_classes: ['this-pc-card'],
        });

        card.append(new Gtk.Image({
            gicon: volEntry.gicon,
            pixel_size: 48,
            valign: Gtk.Align.CENTER,
            opacity: 0.72,
        }));

        const infoCol = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 4,
            hexpand: true,
            valign: Gtk.Align.CENTER,
        });
        infoCol.append(new Gtk.Label({
            label: volEntry.name,
            xalign: 0,
            ellipsize: 3,
            css_classes: ['this-pc-drive-title'],
        }));
        infoCol.append(new Gtk.Label({
            label: volEntry.subtitle,
            xalign: 0,
            ellipsize: 3,
            css_classes: ['this-pc-drive-subtitle'],
        }));
        card.append(infoCol);

        const mountBtn = new Gtk.Button({
            label: _('Mount & Open'),
            valign: Gtk.Align.CENTER,
            css_classes: ['suggested-action'],
        });
        mountBtn.connect('clicked', () => this._mountVolumeAndOpen(volEntry.volume, mountBtn));
        card.append(mountBtn);

        return card;
    }

    _mountVolumeAndOpen(volume, button) {
        button.sensitive = false;
        const mountOp = new Gtk.MountOperation({parent: this._window});
        volume.mount(Gio.MountMountFlags.NONE, mountOp, null, (vol, res) => {
            button.sensitive = true;
            try {
                vol.mount_finish(res);
                const mount = vol.get_mount();
                const uri = mount?.get_root()?.get_uri();
                this._scheduleRefresh();
                if (uri)
                    launchUri(uri);
            } catch (e) {
                if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED))
                    this._showToast(`${_('Operation failed')}: ${e.message}`);
            }
        });
    }

    _buildConnectNetworkBar() {
        const box = new Gtk.Box({
            orientation: Gtk.Orientation.VERTICAL,
            spacing: 8,
            css_classes: ['this-pc-connect-box'],
            margin_top: 4,
        });

        box.append(new Gtk.Label({
            label: _('Connect to Network Drive'),
            xalign: 0,
            css_classes: ['this-pc-drive-title'],
        }));

        const row = new Gtk.Box({
            orientation: Gtk.Orientation.HORIZONTAL,
            spacing: 8,
        });

        const entry = new Gtk.Entry({
            placeholder_text: _('Enter server address (e.g. smb://server/share, sftp://user@host, davs://…)'),
            hexpand: true,
        });

        const connectBtn = new Gtk.Button({
            label: _('Connect'),
            css_classes: ['suggested-action'],
        });

        const doConnect = () => {
            const uri = entry.get_text().trim();
            if (!uri)
                return;
            this._connectToUri(uri, connectBtn);
        };

        entry.connect('activate', doConnect);
        connectBtn.connect('clicked', doConnect);

        row.append(entry);
        row.append(connectBtn);
        box.append(row);
        return box;
    }

    _connectToUri(rawUri, button = null) {
        const uri = rawUri.includes('://') ? rawUri : `smb://${rawUri}`;
        const file = Gio.File.new_for_uri(uri);
        const mountOp = new Gtk.MountOperation({parent: this._window});
        if (button)
            button.sensitive = false;

        file.mount_enclosing_volume(Gio.MountMountFlags.NONE, mountOp, null, (obj, res) => {
            if (button)
                button.sensitive = true;
            try {
                obj.mount_enclosing_volume_finish(res);
                this._scheduleRefresh();
                launchUri(uri);
            } catch (e) {
                if (e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.ALREADY_MOUNTED)) {
                    launchUri(uri);
                } else if (!e.matches?.(Gio.IOErrorEnum, Gio.IOErrorEnum.FAILED_HANDLED)) {
                    // Fallback: hand off to Files (Nautilus) directly
                    try {
                        launchUri(uri);
                    } catch {
                        this._showToast(`${_('Operation failed')}: ${e.message}`);
                    }
                }
            }
        });
    }

    _onShutdown() {
        if (this._refreshTimerId) {
            GLib.source_remove(this._refreshTimerId);
            this._refreshTimerId = 0;
        }
    }
}

const app = new ThisPcApp();
app.run([System.programInvocationName, ...System.programArgs]);
