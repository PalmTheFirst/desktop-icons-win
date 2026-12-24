// Native GNOME Shell 51 modal dialogs for Rename, New Item, App Picker, URL Link, Confirm, and Properties.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {CheckBox} from 'resource:///org/gnome/shell/ui/checkBox.js';
import * as ModalDialog from 'resource:///org/gnome/shell/ui/modalDialog.js';
import * as ShellEntry from 'resource:///org/gnome/shell/ui/shellEntry.js';

import {
    ITEM_KIND,
    formatDateTime,
    formatFileSize,
    formatPermissions,
    splitNameAndExtension,
} from './constants.js';
import {
    calculateDirectoryStats,
    getAllInstalledApps,
    setExecutable,
} from './fileOperations.js';
import {_, format} from './i18n.js';

export const TextInputDialog = GObject.registerClass(
class TextInputDialog extends ModalDialog.ModalDialog {
    _init({title, subtitle, initialValue = '', selectStemOnly = false, isDirectory = false, confirmLabel, validate = null, onConfirm}) {
        super._init({styleClass: 'desktop-dialog'});

        this._validate = validate;
        this._onConfirm = onConfirm;
        this._selectStemOnly = selectStemOnly;
        this._isDirectory = isDirectory;

        const titleLabel = new St.Label({
            text: title,
            style_class: 'desktop-dialog-title',
        });
        this.contentLayout.add_child(titleLabel);

        if (subtitle) {
            const subLabel = new St.Label({
                text: subtitle,
                style_class: 'desktop-dialog-subtitle',
            });
            subLabel.clutter_text.line_wrap = true;
            this.contentLayout.add_child(subLabel);
        }

        this._entry = new St.Entry({
            text: initialValue,
            style_class: 'desktop-dialog-entry',
            can_focus: true,
            x_expand: true,
        });
        ShellEntry.addContextMenu(this._entry);
        this.contentLayout.add_child(this._entry);

        this._errorLabel = new St.Label({
            text: '',
            style_class: 'desktop-dialog-error',
            visible: false,
        });
        this.contentLayout.add_child(this._errorLabel);

        const clutterText = this._entry.get_clutter_text();
        clutterText.connect('activate', () => this._submit());
        clutterText.connect('text-changed', () => this._checkValidation());

        this.addButton({
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
        });
        this._confirmButton = this.addButton({
            label: confirmLabel || _('Create'),
            action: () => this._submit(),
            default: true,
        });

        this.setInitialKeyFocus(this._entry);
        this.connect('opened', () => {
            const text = this._entry.get_text();
            if (this._selectStemOnly && !this._isDirectory) {
                const {stem} = splitNameAndExtension(text, false);
                clutterText.set_selection(0, stem.length);
            } else {
                clutterText.set_selection(0, text.length);
            }
        });
    }

    _checkValidation() {
        const value = this._entry.get_text().trim();
        let errorMsg = null;

        if (!value)
            errorMsg = _('Name cannot be empty.');
        else if (value.includes('/'))
            errorMsg = _('Name cannot contain "/" characters.');
        else if (this._validate)
            errorMsg = this._validate(value);

        if (errorMsg) {
            this._errorLabel.set_text(errorMsg);
            this._errorLabel.show();
            this._confirmButton.reactive = false;
            this._confirmButton.can_focus = false;
            return false;
        }
        this._errorLabel.hide();
        this._confirmButton.reactive = true;
        this._confirmButton.can_focus = true;
        return true;
    }

    _submit() {
        if (!this._checkValidation())
            return;
        const value = this._entry.get_text().trim();
        this.close();
        this._onConfirm?.(value);
    }
});

export const UrlShortcutDialog = GObject.registerClass(
class UrlShortcutDialog extends ModalDialog.ModalDialog {
    _init({onConfirm}) {
        super._init({styleClass: 'desktop-dialog'});
        this._onConfirm = onConfirm;

        this.contentLayout.add_child(new St.Label({
            text: _('Create Web Link'),
            style_class: 'desktop-dialog-title',
        }));

        this.contentLayout.add_child(new St.Label({
            text: _('Shortcut title:'),
            style_class: 'desktop-dialog-subtitle',
        }));
        this._titleEntry = new St.Entry({
            hint_text: 'Google',
            style_class: 'desktop-dialog-entry',
            can_focus: true,
            x_expand: true,
        });
        ShellEntry.addContextMenu(this._titleEntry);
        this.contentLayout.add_child(this._titleEntry);

        this.contentLayout.add_child(new St.Label({
            text: _('Website URL:'),
            style_class: 'desktop-dialog-subtitle',
        }));
        this._urlEntry = new St.Entry({
            hint_text: 'https://www.google.com',
            style_class: 'desktop-dialog-entry',
            can_focus: true,
            x_expand: true,
        });
        ShellEntry.addContextMenu(this._urlEntry);
        this.contentLayout.add_child(this._urlEntry);

        this._errorLabel = new St.Label({
            text: '',
            style_class: 'desktop-dialog-error',
            visible: false,
        });
        this.contentLayout.add_child(this._errorLabel);

        this._titleEntry.get_clutter_text().connect('activate', () => {
            this._urlEntry.grab_key_focus();
        });
        this._urlEntry.get_clutter_text().connect('activate', () => this._submit());

        this.addButton({
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
        });
        this.addButton({
            label: _('Create'),
            action: () => this._submit(),
            default: true,
        });

        this.setInitialKeyFocus(this._titleEntry);
    }

    _submit() {
        const title = this._titleEntry.get_text().trim();
        const url = this._urlEntry.get_text().trim();
        if (!title || !url || !url.includes('.')) {
            this._errorLabel.set_text(_('Please enter a valid title and URL.'));
            this._errorLabel.show();
            return;
        }
        this.close();
        this._onConfirm?.(title, url);
    }
});

export const AppPickerDialog = GObject.registerClass(
class AppPickerDialog extends ModalDialog.ModalDialog {
    _init({onSelect}) {
        super._init({styleClass: 'desktop-dialog'});
        this._onSelect = onSelect;
        this._allApps = getAllInstalledApps();
        this._selectedApp = null;
        this._rowButtons = [];

        this.contentLayout.add_child(new St.Label({
            text: _('Create Application Shortcut'),
            style_class: 'desktop-dialog-title',
        }));

        this._searchEntry = new St.Entry({
            hint_text: _('Search installed applications…'),
            style_class: 'desktop-dialog-entry',
            can_focus: true,
            x_expand: true,
        });
        ShellEntry.addContextMenu(this._searchEntry);
        this._searchEntry.get_clutter_text().connect('text-changed', () => this._rebuildList());
        this._searchEntry.get_clutter_text().connect('activate', () => this._submit());
        this.contentLayout.add_child(this._searchEntry);

        this._listBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_expand: true,
        });

        this._scrollView = new St.ScrollView({
            style_class: 'desktop-app-picker-scroll',
            hscrollbar_policy: St.PolicyType.NEVER,
            vscrollbar_policy: St.PolicyType.AUTOMATIC,
            overlay_scrollbars: true,
            x_expand: true,
            child: this._listBox,
        });
        this.contentLayout.add_child(this._scrollView);

        this.addButton({
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
        });
        this._createButton = this.addButton({
            label: _('Create'),
            action: () => this._submit(),
            default: true,
        });

        this._rebuildList();
        this.setInitialKeyFocus(this._searchEntry);
    }

    _rebuildList() {
        this._listBox.destroy_all_children();
        this._rowButtons = [];
        this._selectedApp = null;

        const query = this._searchEntry.get_text().trim().toLowerCase();
        const filtered = query
            ? this._allApps.filter(app => {
                const name = (app.get_display_name() || '').toLowerCase();
                const desc = (app.get_description() || '').toLowerCase();
                const id = (app.get_id() || '').toLowerCase();
                return name.includes(query) || desc.includes(query) || id.includes(query);
            })
            : this._allApps;

        if (filtered.length === 0) {
            this._listBox.add_child(new St.Label({
                text: _('No applications match your search.'),
                style_class: 'desktop-dialog-subtitle',
            }));
            this._createButton.reactive = false;
            return;
        }

        const limit = Math.min(filtered.length, 100);
        for (let i = 0; i < limit; i++) {
            const app = filtered[i];
            const rowBox = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'desktop-app-picker-row',
                x_expand: true,
            });
            const icon = new St.Icon({
                gicon: app.get_icon(),
                fallback_icon_name: 'application-x-executable',
                icon_size: 24,
            });
            const label = new St.Label({
                text: app.get_display_name() || app.get_name() || app.get_id(),
                y_align: Clutter.ActorAlign.CENTER,
                x_expand: true,
            });
            rowBox.add_child(icon);
            rowBox.add_child(label);

            const btn = new St.Button({
                child: rowBox,
                x_expand: true,
                can_focus: true,
                reactive: true,
            });
            btn.connect('clicked', () => {
                if (this._selectedApp === app) {
                    this._submit();
                    return;
                }
                this._selectRow(btn, app);
            });
            this._listBox.add_child(btn);
            this._rowButtons.push({btn, rowBox, app});
        }

        if (this._rowButtons.length > 0)
            this._selectRow(this._rowButtons[0].btn, this._rowButtons[0].app);
    }

    _selectRow(targetBtn, app) {
        this._selectedApp = app;
        for (const entry of this._rowButtons) {
            if (entry.btn === targetBtn)
                entry.rowBox.add_style_class_name('selected');
            else
                entry.rowBox.remove_style_class_name('selected');
        }
        this._createButton.reactive = true;
    }

    _submit() {
        if (!this._selectedApp)
            return;
        const chosen = this._selectedApp;
        this.close();
        this._onSelect?.(chosen);
    }
});

export const ConfirmDialog = GObject.registerClass(
class ConfirmDialog extends ModalDialog.ModalDialog {
    _init({title, message, confirmLabel, onConfirm}) {
        super._init({styleClass: 'desktop-dialog'});
        this._onConfirm = onConfirm;

        this.contentLayout.add_child(new St.Label({
            text: title,
            style_class: 'desktop-dialog-title',
        }));

        const body = new St.Label({
            text: message,
            style_class: 'desktop-dialog-subtitle',
        });
        body.clutter_text.line_wrap = true;
        this.contentLayout.add_child(body);

        this.addButton({
            label: _('Cancel'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
            default: true,
        });
        this.addButton({
            label: confirmLabel || _('Delete'),
            action: () => {
                this.close();
                this._onConfirm?.();
            },
        });
    }
});

export const PropertiesDialog = GObject.registerClass(
class PropertiesDialog extends ModalDialog.ModalDialog {
    _init({items, onPermissionsChanged = null}) {
        super._init({styleClass: 'desktop-dialog'});
        this._cancellable = new Gio.Cancellable();
        this._destroyed = false;

        this.connect('closed', () => {
            this._destroyed = true;
            this._cancellable.cancel();
        });

        const single = items.length === 1 ? items[0] : null;
        const headerBox = new St.BoxLayout({
            orientation: Clutter.Orientation.HORIZONTAL,
            style_class: 'desktop-properties-header',
        });

        const headerIcon = new St.Icon({
            gicon: single ? single.gicon : new Gio.ThemedIcon({name: 'document-multiple'}),
            fallback_icon_name: single?.isDirectory ? 'folder' : 'text-x-generic',
            icon_size: 48,
            y_align: Clutter.ActorAlign.CENTER,
        });
        headerBox.add_child(headerIcon);

        const titleCol = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
        });
        titleCol.add_child(new St.Label({
            text: single
                ? format('Properties — %s', single.rawDisplayName || single.fileName)
                : format('Properties — %d items', items.length),
            style_class: 'desktop-dialog-title',
        }));
        headerBox.add_child(titleCol);
        this.contentLayout.add_child(headerBox);

        const grid = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'desktop-properties-grid',
        });
        this.contentLayout.add_child(grid);

        const addRow = (key, initialValue) => {
            const row = new St.BoxLayout({
                orientation: Clutter.Orientation.HORIZONTAL,
                style_class: 'desktop-properties-row',
            });
            row.add_child(new St.Label({
                text: `${key}:`,
                style_class: 'desktop-properties-key',
            }));
            const valLabel = new St.Label({
                text: initialValue,
                style_class: 'desktop-properties-value',
                x_expand: true,
            });
            valLabel.clutter_text.line_wrap = true;
            row.add_child(valLabel);
            grid.add_child(row);
            return valLabel;
        };

        if (single) {
            let typeLabel;
            if (single.kind === ITEM_KIND.COMPUTER)
                typeLabel = _('Computer');
            else if (single.kind === ITEM_KIND.HOME || single.kind === ITEM_KIND.TRASH)
                typeLabel = _('System Folder');
            else if (single.kind === ITEM_KIND.VOLUME)
                typeLabel = _('Mounted Drive');
            else if (single.isSymlink)
                typeLabel = `${_('Symbolic Link')} (${single.contentType})`;
            else if (single.isDesktopFile)
                typeLabel = _('Application Shortcut');
            else if (single.isDirectory)
                typeLabel = _('Folder (Directory)');
            else {
                const desc = Gio.content_type_get_description(single.contentType);
                typeLabel = desc ? `${desc} (${single.contentType})` : single.contentType;
            }

            addRow(_('Type'), typeLabel);
            if (single.kind === ITEM_KIND.COMPUTER) {
                addRow(_('Computer'), GLib.get_host_name());
                try {
                    const rootFile = Gio.File.new_for_path('/');
                    const fsInfo = rootFile.query_filesystem_info(
                        `${Gio.FILE_ATTRIBUTE_FILESYSTEM_SIZE},${Gio.FILE_ATTRIBUTE_FILESYSTEM_FREE},${Gio.FILE_ATTRIBUTE_FILESYSTEM_TYPE}`,
                        null
                    );
                    const total = fsInfo.get_attribute_uint64(Gio.FILE_ATTRIBUTE_FILESYSTEM_SIZE);
                    const free = fsInfo.get_attribute_uint64(Gio.FILE_ATTRIBUTE_FILESYSTEM_FREE);
                    addRow(_('System Drive'), format('%s free of %s', formatFileSize(free), formatFileSize(total)));
                } catch {
                    // Ignore fs query failure
                }
            } else if (single.path)
                addRow(_('Location'), GLib.path_get_dirname(single.path));
            else if (single.uri)
                addRow(_('Location'), single.uri);

            if (single.isSymlink && single.symlinkTarget)
                addRow(_('Target'), single.symlinkTarget);

            if (single.kind === ITEM_KIND.COMPUTER) {
                // Handled above
            } else if (single.kind === ITEM_KIND.TRASH) {
                addRow(_('Contents'), single.trashCount > 0 ? format('%d items', single.trashCount) : _('Empty'));
            } else if (single.isDirectory && single.file && single.path) {
                const contentsLabel = addRow(_('Contents'), _('Calculating…'));
                this._loadDirectoryStats(single.file, contentsLabel);
            } else if (single.isRealFile) {
                addRow(_('Size'), `${formatFileSize(single.size)} (${single.size.toLocaleString()} B)`);
            }

            if (single.isRealFile) {
                addRow(_('Modified'), formatDateTime(single.modifiedTime));
                addRow(_('Accessed'), formatDateTime(single.accessTime));
                if (single.unixMode !== null)
                    addRow(_('Permissions'), formatPermissions(single.unixMode));

                if (!single.isDirectory && single.file) {
                    grid.add_child(new St.Widget({style_class: 'desktop-properties-separator'}));
                    const execCheck = new CheckBox(_('Allow executing file as program'));
                    execCheck.checked = Boolean(single.unixMode !== null ? (single.unixMode & 0o111) : single.canExecute);
                    execCheck.connect('clicked', async () => {
                        try {
                            await setExecutable(single.file, execCheck.checked);
                            onPermissionsChanged?.();
                        } catch (e) {
                            console.warn(`[desktop-icons-win] Failed to toggle executable bit: ${e.message}`);
                            execCheck.checked = !execCheck.checked;
                        }
                    });
                    grid.add_child(execCheck);
                }
            }
        } else {
            const realItems = items.filter(i => i.isRealFile);
            const folders = realItems.filter(i => i.isDirectory);
            const files = realItems.filter(i => !i.isDirectory);
            const immediateBytes = files.reduce((acc, i) => acc + (i.size || 0), 0);

            addRow(_('Contents'), format('%d items', items.length));
            const sizeLabel = addRow(_('Size'), folders.length > 0 ? _('Calculating…') : formatFileSize(immediateBytes));

            if (folders.length > 0) {
                this._loadMultiStats(folders, immediateBytes, sizeLabel);
            }
        }

        this.addButton({
            label: _('Close'),
            action: () => this.close(),
            key: Clutter.KEY_Escape,
            default: true,
        });
    }

    async _loadDirectoryStats(dirFile, label) {
        try {
            const {totalBytes, totalItems} = await calculateDirectoryStats(dirFile, this._cancellable);
            if (this._destroyed)
                return;
            const itemText = totalItems === 0
                ? _('Empty')
                : totalItems === 1
                    ? _('1 item')
                    : format('%d items', totalItems);
            label.set_text(`${itemText} (${formatFileSize(totalBytes)})`);
        } catch {
            if (!this._destroyed)
                label.set_text('—');
        }
    }

    async _loadMultiStats(folders, baseBytes, label) {
        let sumBytes = baseBytes;
        try {
            for (const folder of folders) {
                if (this._destroyed || !folder.file)
                    return;
                const {totalBytes} = await calculateDirectoryStats(folder.file, this._cancellable);
                sumBytes += totalBytes;
            }
            if (!this._destroyed)
                label.set_text(formatFileSize(sumBytes));
        } catch {
            if (!this._destroyed)
                label.set_text(formatFileSize(sumBytes));
        }
    }
});
