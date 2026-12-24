// Complete Windows-style Desktop & Icon context menus built on GNOME Shell 51 PopupMenu.
import Clutter from 'gi://Clutter';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';

import {ITEM_KIND, SORT_BY, SORT_ORDER} from './constants.js';
import {
    getAppsForContentType,
    hasClipboardFiles,
    listUserTemplates,
} from './fileOperations.js';
import {_, format} from './i18n.js';

function addMenuAction(menu, label, iconName, callback, opts = {}) {
    const item = iconName
        ? new PopupMenu.PopupImageMenuItem(label, iconName)
        : new PopupMenu.PopupMenuItem(label);

    if (opts.bold)
        item.label.add_style_class_name('desktop-context-menu-primary-label');

    if (opts.shortcut) {
        const spacer = new St.Widget({x_expand: true});
        const shortcutLabel = new St.Label({
            text: opts.shortcut,
            style_class: 'desktop-context-menu-shortcut',
            y_align: Clutter.ActorAlign.CENTER,
        });
        item.add_child(spacer);
        item.add_child(shortcutLabel);
    }

    if (opts.ornament !== undefined)
        item.setOrnament(opts.ornament);

    if (opts.sensitive === false)
        item.setSensitive(false);

    item.connect('activate', () => callback());
    menu.addMenuItem(item);
    return item;
}

function addSubMenu(menu, label, iconName) {
    const sub = new PopupMenu.PopupSubMenuMenuItem(label, Boolean(iconName));
    if (iconName && sub.icon)
        sub.icon.icon_name = iconName;
    menu.addMenuItem(sub);
    return sub;
}

export class DesktopContextMenuController {
    constructor(manager) {
        this._manager = manager;
        this._activeMenu = null;
        this._menuManager = null;
    }

    close() {
        if (this._activeMenu) {
            const menu = this._activeMenu;
            this._activeMenu = null;
            this._menuManager = null;
            try {
                menu.close(false);
            } catch {
                // Ignore close error
            }
            menu.destroy();
        }
    }

    destroy() {
        this.close();
    }

    _createAndOpenMenu(stageX, stageY, populateFn) {
        this.close();

        const menu = new PopupMenu.PopupMenu(Main.layoutManager.dummyCursor, 0, St.Side.TOP);
        menu.actor.add_style_class_name('background-menu');
        menu.actor.add_style_class_name('desktop-context-menu');

        populateFn(menu);

        Main.layoutManager.uiGroup.add_child(menu.actor);
        menu.actor.hide();

        const menuManager = new PopupMenu.PopupMenuManager(Main.layoutManager.dummyCursor);
        menuManager.addMenu(menu);

        this._activeMenu = menu;
        this._menuManager = menuManager;

        menu.connect('open-state-changed', (_m, isOpen) => {
            if (!isOpen && this._activeMenu === menu) {
                this._activeMenu = null;
                this._menuManager = null;
                menu.destroy();
            }
        });

        Main.layoutManager.setDummyCursorGeometry(Math.round(stageX), Math.round(stageY), 0, 0);
        menu.open(true);
    }

    openDesktopMenu(stageX, stageY, monitorIndex) {
        const manager = this._manager;
        const settings = manager.settings;

        this._createAndOpenMenu(stageX, stageY, menu => {
            // --- View ---
            const viewSub = addSubMenu(menu, _('View'), 'view-grid-symbolic');
            const preset = settings.get_string('icon-size-preset');

            addMenuAction(viewSub.menu, _('Large icons'), null, () => {
                settings.set_string('icon-size-preset', 'large');
            }, {ornament: preset === 'large' ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE});

            addMenuAction(viewSub.menu, _('Medium icons'), null, () => {
                settings.set_string('icon-size-preset', 'medium');
            }, {ornament: preset === 'medium' ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE});

            addMenuAction(viewSub.menu, _('Small icons'), null, () => {
                settings.set_string('icon-size-preset', 'small');
            }, {ornament: preset === 'small' ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE});

            viewSub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            const autoArrange = settings.get_boolean('auto-arrange');
            addMenuAction(viewSub.menu, _('Auto arrange icons'), null, () => {
                settings.set_boolean('auto-arrange', !autoArrange);
            }, {ornament: autoArrange ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE});

            const alignGrid = settings.get_boolean('align-to-grid');
            addMenuAction(viewSub.menu, _('Align icons to grid'), null, () => {
                settings.set_boolean('align-to-grid', !alignGrid);
            }, {ornament: alignGrid ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE});

            viewSub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            const showIcons = settings.get_boolean('show-desktop-icons');
            addMenuAction(viewSub.menu, _('Show desktop icons'), null, () => {
                settings.set_boolean('show-desktop-icons', !showIcons);
            }, {ornament: showIcons ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE});

            const showHidden = settings.get_boolean('show-hidden-files');
            addMenuAction(viewSub.menu, _('Show hidden files'), null, () => {
                settings.set_boolean('show-hidden-files', !showHidden);
            }, {ornament: showHidden ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE});

            // --- Sort by ---
            const sortSub = addSubMenu(menu, _('Sort by'), 'view-sort-ascending-symbolic');
            const sortBy = settings.get_string('sort-by');
            const sortOrder = settings.get_string('sort-order');
            const foldersFirst = settings.get_boolean('folders-first');

            const triggerSort = key => {
                if (sortBy === key) {
                    const nextOrder = sortOrder === SORT_ORDER.ASCENDING
                        ? SORT_ORDER.DESCENDING
                        : SORT_ORDER.ASCENDING;
                    settings.set_string('sort-order', nextOrder);
                } else {
                    settings.set_string('sort-by', key);
                }
                manager.sortAllIconsNow();
            };

            addMenuAction(sortSub.menu, _('Name'), null, () => triggerSort(SORT_BY.NAME), {
                ornament: sortBy === SORT_BY.NAME ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE,
            });
            addMenuAction(sortSub.menu, _('Size'), null, () => triggerSort(SORT_BY.SIZE), {
                ornament: sortBy === SORT_BY.SIZE ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE,
            });
            addMenuAction(sortSub.menu, _('Item type'), null, () => triggerSort(SORT_BY.TYPE), {
                ornament: sortBy === SORT_BY.TYPE ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE,
            });
            addMenuAction(sortSub.menu, _('Date modified'), null, () => triggerSort(SORT_BY.MODIFIED), {
                ornament: sortBy === SORT_BY.MODIFIED ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE,
            });

            sortSub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            addMenuAction(sortSub.menu, _('Ascending'), null, () => {
                settings.set_string('sort-order', SORT_ORDER.ASCENDING);
                manager.sortAllIconsNow();
            }, {ornament: sortOrder === SORT_ORDER.ASCENDING ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE});

            addMenuAction(sortSub.menu, _('Descending'), null, () => {
                settings.set_string('sort-order', SORT_ORDER.DESCENDING);
                manager.sortAllIconsNow();
            }, {ornament: sortOrder === SORT_ORDER.DESCENDING ? PopupMenu.Ornament.DOT : PopupMenu.Ornament.NONE});

            sortSub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            addMenuAction(sortSub.menu, _('Folders first'), null, () => {
                settings.set_boolean('folders-first', !foldersFirst);
                manager.sortAllIconsNow();
            }, {ornament: foldersFirst ? PopupMenu.Ornament.CHECK : PopupMenu.Ornament.NONE});

            // --- Refresh ---
            addMenuAction(menu, _('Refresh'), 'view-refresh-symbolic', () => {
                manager.refresh();
            }, {shortcut: 'F5'});

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            // --- Paste ---
            const canPaste = hasClipboardFiles(St.Clipboard.get_default());
            addMenuAction(menu, _('Paste'), 'edit-paste-symbolic', () => {
                manager.pasteFromClipboard(stageX, stageY, monitorIndex);
            }, {shortcut: 'Ctrl+V', sensitive: canPaste});

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            // --- New ---
            const newSub = addSubMenu(menu, _('New'), 'list-add-symbolic');
            addMenuAction(newSub.menu, _('Folder'), 'folder-new-symbolic', () => {
                manager.promptNewFolder(stageX, stageY, monitorIndex);
            }, {shortcut: 'Ctrl+Shift+N'});

            addMenuAction(newSub.menu, _('Text Document'), 'document-new-symbolic', () => {
                manager.promptNewDocument('txt', stageX, stageY, monitorIndex);
            });

            addMenuAction(newSub.menu, _('Markdown Document'), 'text-x-generic-symbolic', () => {
                manager.promptNewDocument('md', stageX, stageY, monitorIndex);
            });

            newSub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            addMenuAction(newSub.menu, _('Application Shortcut…'), 'application-x-executable-symbolic', () => {
                manager.promptNewAppShortcut(stageX, stageY, monitorIndex);
            });

            addMenuAction(newSub.menu, _('Web Link (URL)…'), 'web-browser-symbolic', () => {
                manager.promptNewUrlShortcut(stageX, stageY, monitorIndex);
            });

            const templates = listUserTemplates();
            if (templates.length > 0) {
                newSub.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                for (const tpl of templates.slice(0, 15)) {
                    addMenuAction(newSub.menu, tpl.name, tpl.icon || 'document-new-symbolic', () => {
                        manager.createItemFromTemplate(tpl.file, stageX, stageY, monitorIndex);
                    });
                }
            }

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            // --- Open Desktop in Files & Terminal ---
            addMenuAction(menu, _('Open in Files'), 'system-file-manager-symbolic', () => {
                manager.openDesktopInFiles();
            });
            addMenuAction(menu, _('Open in Terminal'), 'utilities-terminal-symbolic', () => {
                manager.openDirectoryInTerminal(manager.desktopDirPath);
            });

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            // --- GNOME Display / Background / Extension Settings ---
            menu.addSettingsAction(_('Display Settings'), 'gnome-display-panel.desktop');
            menu.addSettingsAction(_('Change Background…'), 'gnome-background-panel.desktop');
            addMenuAction(menu, _('Desktop Icons Settings…'), 'preferences-system-symbolic', () => {
                manager.openPreferences();
            });
        });
    }

    openIconMenu(stageX, stageY, primaryItem, selectedItems) {
        const manager = this._manager;
        const count = selectedItems.length;
        const single = count === 1 ? primaryItem : null;
        const realSelected = selectedItems.filter(i => i.isRealFile);

        this._createAndOpenMenu(stageX, stageY, menu => {
            // --- Special This PC menu ---
            if (single && single.kind === ITEM_KIND.COMPUTER) {
                addMenuAction(menu, _('Open'), 'computer-symbolic', () => {
                    manager.openItems([single]);
                }, {bold: true, shortcut: 'Enter'});

                addMenuAction(menu, _('Open in Files (Other Locations)'), 'system-file-manager-symbolic', () => {
                    manager.openOtherLocations();
                });

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                addMenuAction(menu, _('Manage Disks'), 'drive-harddisk-symbolic', () => {
                    manager.openDisks();
                });

                menu.addSettingsAction(_('System Settings'), 'org.gnome.Settings.desktop');

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                addMenuAction(menu, _('Properties'), 'document-properties-symbolic', () => {
                    manager.showProperties([single]);
                }, {shortcut: 'Alt+Enter'});
                return;
            }

            // --- Special Trash menu ---
            if (single && single.kind === ITEM_KIND.TRASH) {
                addMenuAction(menu, _('Open Trash'), 'user-trash-symbolic', () => {
                    manager.openItems([single]);
                }, {bold: true});

                addMenuAction(menu, _('Empty Trash…'), 'edit-delete-symbolic', () => {
                    manager.promptEmptyTrash();
                }, {sensitive: single.trashCount > 0});

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                addMenuAction(menu, _('Properties'), 'document-properties-symbolic', () => {
                    manager.showProperties([single]);
                }, {shortcut: 'Alt+Enter'});
                return;
            }

            // --- Special Home / Volume menus ---
            if (single && (single.kind === ITEM_KIND.HOME || single.kind === ITEM_KIND.VOLUME)) {
                addMenuAction(menu, _('Open'), 'folder-open-symbolic', () => {
                    manager.openItems([single]);
                }, {bold: true});

                if (single.path) {
                    addMenuAction(menu, _('Open in Terminal'), 'utilities-terminal-symbolic', () => {
                        manager.openDirectoryInTerminal(single.path);
                    });
                }

                if (single.kind === ITEM_KIND.VOLUME && single.mount) {
                    const canEject = single.mount.can_eject();
                    const canUnmount = single.mount.can_unmount();
                    if (canEject || canUnmount) {
                        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                        addMenuAction(
                            menu,
                            canEject ? _('Eject') : _('Unmount'),
                            'media-eject-symbolic',
                            () => manager.ejectVolume(single)
                        );
                    }
                }

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
                addMenuAction(menu, _('Properties'), 'document-properties-symbolic', () => {
                    manager.showProperties([single]);
                }, {shortcut: 'Alt+Enter'});
                return;
            }

            // --- Regular File(s) & Multi-Selection ---
            const openLabel = count > 1 ? format('Open (%d items)', count) : _('Open');
            addMenuAction(menu, openLabel, 'document-open-symbolic', () => {
                manager.openItems(selectedItems);
            }, {bold: true, shortcut: 'Enter'});

            // Open With submenu (when single real file/folder or same content type)
            if (single && single.isRealFile && !single.isDesktopFile) {
                const apps = getAppsForContentType(single.contentType);
                if (apps.length > 0) {
                    const openWithSub = addSubMenu(menu, _('Open With'), 'applications-other-symbolic');
                    for (const app of apps.slice(0, 12)) {
                        addMenuAction(
                            openWithSub.menu,
                            app.get_display_name() || app.get_name(),
                            app.get_icon() || 'application-x-executable-symbolic',
                            () => manager.openItemsWithApp(selectedItems, app)
                        );
                    }
                }
            }

            // Folder-specific: Open in Terminal
            if (single && single.isDirectory && single.path) {
                addMenuAction(menu, _('Open in Terminal'), 'utilities-terminal-symbolic', () => {
                    manager.openDirectoryInTerminal(single.path);
                });
            }

            // .desktop launcher trust toggle
            if (single && single.isDesktopFile && !single.desktopUrl) {
                const label = single.isTrustedLauncher
                    ? _('Disallow Launching')
                    : _('Allow Launching');
                addMenuAction(menu, label, 'security-high-symbolic', () => {
                    manager.toggleDesktopFileTrust(single);
                });
            }

            // Executable file runner
            if (single && single.isExecutableFile) {
                addMenuAction(menu, _('Run as Program'), 'media-playback-start-symbolic', () => {
                    manager.runExecutable(single);
                });
            }

            if (realSelected.length > 0) {
                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                addMenuAction(menu, _('Cut'), 'edit-cut-symbolic', () => {
                    manager.cutSelection();
                }, {shortcut: 'Ctrl+X'});

                addMenuAction(menu, _('Copy'), 'edit-copy-symbolic', () => {
                    manager.copySelection();
                }, {shortcut: 'Ctrl+C'});

                if (single && single.path) {
                    addMenuAction(menu, _('Copy Path'), 'edit-paste-symbolic', () => {
                        manager.copyItemPath(single);
                    });
                }

                addMenuAction(menu, _('Duplicate'), 'edit-copy-symbolic', () => {
                    manager.duplicateSelection();
                });

                if (single && single.isRealFile) {
                    addMenuAction(menu, _('Create Shortcut (Link)'), 'insert-link-symbolic', () => {
                        manager.createSymlinkForItem(single);
                    });
                }

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                addMenuAction(menu, _('Compress to ZIP…'), 'package-x-generic-symbolic', () => {
                    manager.compressSelection();
                });

                if (single && single.isArchive) {
                    addMenuAction(menu, _('Extract Here'), 'extract-archive-symbolic', () => {
                        manager.extractArchive(single);
                    });
                }

                menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

                if (single && single.isRealFile) {
                    addMenuAction(menu, _('Rename…'), 'document-edit-symbolic', () => {
                        manager.promptRename(single);
                    }, {shortcut: 'F2'});
                }

                addMenuAction(menu, _('Move to Trash'), 'user-trash-symbolic', () => {
                    manager.trashSelection();
                }, {shortcut: 'Del'});

                addMenuAction(menu, _('Delete Permanently…'), 'edit-delete-symbolic', () => {
                    manager.promptDeletePermanently();
                }, {shortcut: 'Shift+Del'});
            }

            menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

            addMenuAction(menu, _('Properties'), 'document-properties-symbolic', () => {
                manager.showProperties(selectedItems);
            }, {shortcut: 'Alt+Enter'});
        });
    }
}
