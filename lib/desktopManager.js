// Central coordinator for Desktop Icons (Windows Style) on GNOME Shell 51.
import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {
    ITEM_KIND,
    MULTI_MONITOR_MODE,
    getCellDimensions,
} from './constants.js';
import {DesktopContextMenuController} from './contextMenu.js';
import {DesktopGrid} from './desktopGrid.js';
import {DesktopIcon} from './desktopIcon.js';
import {
    DesktopItem,
    FILE_QUERY_ATTRIBUTES,
    sortDesktopItems,
} from './desktopItem.js';
import {
    AppPickerDialog,
    ConfirmDialog,
    PropertiesDialog,
    TextInputDialog,
    UrlShortcutDialog,
} from './dialogs.js';
import {
    clearInternalCutState,
    compressItemsToZip,
    copyTextToClipboard,
    copyUrisToDirectory,
    createAppShortcut,
    createEmptyFile,
    createFolder,
    createFromTemplate,
    createSymlink,
    createUrlShortcut,
    deleteItemsPermanently,
    duplicateItems,
    ejectOrUnmountMount,
    emptyTrash,
    extractArchiveHere,
    getClipboardFilesAsync,
    getDesktopDirFile,
    getDesktopDirPath,
    getInternalClipboardState,
    moveUrisToDirectory,
    openDisksUtility,
    openFolderInFiles,
    openInTerminal,
    openItem,
    openItemsWithApp,
    openOtherLocationsInFiles,
    queryTrashCount,
    renameItem,
    resolveUniqueChildFile,
    runExecutableItem,
    setClipboardFiles,
    setDesktopFileTrusted,
    trashItems,
} from './fileOperations.js';
import {
    cellKey,
    coordsToCell,
    findNearestFreeCell,
    findNextFreeCell,
    findSpatialNeighbor,
} from './gridMath.js';
import {_, format} from './i18n.js';
import {PositionStore} from './positionStore.js';
import {Thumbnailer} from './thumbnailer.js';

const FILE_MONITOR_DEBOUNCE_MS = 160;
const TRASH_MONITOR_DEBOUNCE_MS = 220;
const TYPEAHEAD_RESET_MS = 900;

function enumerateDesktopChildrenAsync(dirFile, cancellable) {
    return new Promise((resolve, reject) => {
        dirFile.enumerate_children_async(
            FILE_QUERY_ATTRIBUTES,
            Gio.FileQueryInfoFlags.NONE,
            GLib.PRIORITY_DEFAULT,
            cancellable,
            (obj, res) => {
                try {
                    const enumerator = obj.enumerate_children_finish(res);
                    const results = [];
                    const pump = () => {
                        enumerator.next_files_async(100, GLib.PRIORITY_DEFAULT, cancellable, (en, nextRes) => {
                            try {
                                const batch = en.next_files_finish(nextRes);
                                if (!batch || batch.length === 0) {
                                    en.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
                                    resolve(results);
                                    return;
                                }
                                for (const info of batch)
                                    results.push(info);
                                pump();
                            } catch (e) {
                                en.close_async(GLib.PRIORITY_DEFAULT, null, () => {});
                                reject(e);
                            }
                        });
                    };
                    pump();
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

export class DesktopManager {
    constructor(extension) {
        this._extension = extension;
        this.settings = extension.getSettings();
        this._destroyed = false;

        this.desktopDirPath = getDesktopDirPath();
        GLib.mkdir_with_parents(this.desktopDirPath, 0o755);
        this._desktopDirFile = getDesktopDirFile();

        this._positionStore = new PositionStore();
        this._thumbnailer = new Thumbnailer();
        this._menuController = new DesktopContextMenuController(this);

        this._grids = new Map(); // monitorIndex -> DesktopGrid
        this._items = []; // DesktopItem[]
        this._itemsById = new Map(); // id -> DesktopItem
        this._iconActorsById = new Map(); // id -> DesktopIcon
        this._orderedIds = [];

        this._selectedIds = new Set();
        this._focusedId = null;
        this._anchorId = null;
        this._trashCount = 0;

        // Pending placement target for right-click "New -> ..." / "Paste"
        this._pendingPlacement = null; // { monitorIndex, stageX, stageY, createdNames?: Set }

        // Drag state across monitors
        this._dragState = null;

        // Type-ahead search buffer
        this._typeAheadText = '';
        this._typeAheadTimerId = 0;

        // Timers & cancellables
        this._refreshCancellable = null;
        this._fileMonitorTimerId = 0;
        this._trashMonitorTimerId = 0;
        this._relayoutTimerId = 0;
        this._raisingRoot = false;

        // Signal tracking arrays
        this._signalConnections = [];

        this._setupRootActor();
        this._setupMonitors();
        this._setupWatchers();
        this._setupSettingsListeners();

        this.refresh();
    }

    _connect(obj, signal, handler) {
        const id = obj.connect(signal, handler);
        this._signalConnections.push({obj, id});
        return id;
    }

    _setupRootActor() {
        this._root = new St.Widget({
            name: 'desktop-icons-root',
            reactive: false,
            clip_to_allocation: false,
        });

        const bgGroup = Main.layoutManager._backgroundGroup;
        bgGroup.add_child(this._root);
        this._raiseRootInBackgroundGroup();

        // Keep our desktop layer above newly faded Meta.BackgroundActors
        this._connect(bgGroup, 'child-added', () => {
            if (!this._destroyed)
                this._raiseRootInBackgroundGroup();
        });
    }

    _raiseRootInBackgroundGroup() {
        if (this._raisingRoot || !this._root)
            return;
        const parent = this._root.get_parent();
        if (!parent)
            return;
        this._raisingRoot = true;
        try {
            parent.set_child_above_sibling(this._root, null);
        } finally {
            this._raisingRoot = false;
        }
    }

    _setupMonitors() {
        this._rebuildGrids();

        this._connect(Main.layoutManager, 'monitors-changed', () => {
            this._scheduleMonitorRelayout();
        });
        this._connect(global.display, 'workareas-changed', () => {
            this._scheduleMonitorRelayout();
        });
    }

    _scheduleMonitorRelayout() {
        if (this._relayoutTimerId) {
            GLib.source_remove(this._relayoutTimerId);
            this._relayoutTimerId = 0;
        }
        this._relayoutTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, 120, () => {
            this._relayoutTimerId = 0;
            if (!this._destroyed) {
                this._rebuildGrids();
                this._layoutItems();
            }
            return GLib.SOURCE_REMOVE;
        });
    }

    _getActiveMonitorIndices() {
        const monitors = Main.layoutManager.monitors || [];
        if (monitors.length === 0)
            return [];

        const primary = Main.layoutManager.primaryIndex >= 0
            ? Main.layoutManager.primaryIndex
            : 0;
        const mode = this.settings.get_string('multi-monitor-mode');

        if (mode === MULTI_MONITOR_MODE.PRIMARY)
            return [primary];

        const indices = [primary];
        for (let i = 0; i < monitors.length; i++) {
            if (i !== primary)
                indices.push(i);
        }
        return indices;
    }

    _getWorkAreaForMonitor(monitorIndex) {
        try {
            const ws = global.workspace_manager.get_workspace_by_index(0);
            if (ws) {
                const area = ws.get_work_area_for_monitor(monitorIndex);
                if (area && area.width > 0 && area.height > 0)
                    return {x: area.x, y: area.y, width: area.width, height: area.height};
            }
        } catch {
            // Fall back to monitor rect
        }
        const mon = Main.layoutManager.monitors[monitorIndex];
        return mon ? {x: mon.x, y: mon.y, width: mon.width, height: mon.height} : {x: 0, y: 0, width: 1280, height: 720};
    }

    _rebuildGrids() {
        this.cancelIconDrag();
        this.closeContextMenu();

        for (const grid of this._grids.values())
            grid.destroy();
        this._grids.clear();
        this._iconActorsById.clear();

        const activeMonitors = this._getActiveMonitorIndices();
        const showIcons = this.settings.get_boolean('show-desktop-icons');

        for (const monitorIndex of activeMonitors) {
            const workArea = this._getWorkAreaForMonitor(monitorIndex);
            const grid = new DesktopGrid(monitorIndex, workArea, this);
            grid.setIconsVisible(showIcons);
            this._root.add_child(grid);
            this._grids.set(monitorIndex, grid);
        }

        this._raiseRootInBackgroundGroup();
    }

    _setupWatchers() {
        // 1. Desktop folder monitor
        try {
            this._desktopMonitor = this._desktopDirFile.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._connect(this._desktopMonitor, 'changed', (_mon, file, _other, eventType) => {
                if (file) {
                    const p = file.get_path();
                    if (p)
                        this._thumbnailer.invalidatePath(p);
                }
                if (eventType === Gio.FileMonitorEvent.CHANGED)
                    return; // Wait for CHANGES_DONE_HINT / CREATED / DELETED
                this._scheduleRefresh();
            });
        } catch (e) {
            console.warn(`[desktop-icons-win] Could not watch desktop directory: ${e.message}`);
        }

        // 2. Trash monitor
        try {
            const trashFile = Gio.File.new_for_uri('trash:///');
            this._trashMonitor = trashFile.monitor_directory(Gio.FileMonitorFlags.NONE, null);
            this._connect(this._trashMonitor, 'changed', () => {
                this._scheduleTrashRefresh();
            });
        } catch (e) {
            console.warn(`[desktop-icons-win] Could not watch Trash: ${e.message}`);
        }

        // 3. Volume / removable drive monitor
        try {
            this._volumeMonitor = Gio.VolumeMonitor.get();
            this._connect(this._volumeMonitor, 'mount-added', () => this._scheduleRefresh());
            this._connect(this._volumeMonitor, 'mount-removed', () => this._scheduleRefresh());
            this._connect(this._volumeMonitor, 'mount-changed', () => this._scheduleRefresh());
        } catch (e) {
            console.warn(`[desktop-icons-win] Could not initialize VolumeMonitor: ${e.message}`);
        }
    }

    _setupSettingsListeners() {
        this._connect(this.settings, 'changed', (_settings, key) => {
            if (this._destroyed)
                return;

            switch (key) {
            case 'show-desktop-icons': {
                const visible = this.settings.get_boolean('show-desktop-icons');
                for (const grid of this._grids.values())
                    grid.setIconsVisible(visible);
                if (!visible)
                    this.clearSelection();
                break;
            }
            case 'multi-monitor-mode':
                this._rebuildGrids();
                this._layoutItems();
                break;
            case 'show-hidden-files':
            case 'show-computer':
            case 'show-home':
            case 'show-trash':
            case 'show-volumes':
                this.refresh();
                break;
            case 'auto-arrange':
                if (this.settings.get_boolean('auto-arrange'))
                    this.sortAllIconsNow();
                else
                    this._layoutItems();
                break;
            case 'align-to-grid':
            case 'icon-size-preset':
            case 'custom-icon-size':
            case 'label-font-size':
            case 'label-max-lines':
            case 'grid-spacing':
            case 'show-thumbnails':
            case 'show-file-extensions':
            case 'show-emblems':
            case 'start-corner':
            case 'fill-direction':
                this._layoutItems();
                break;
            case 'sort-by':
            case 'sort-order':
            case 'folders-first':
                if (this.settings.get_boolean('auto-arrange'))
                    this.sortAllIconsNow();
                break;
            default:
                break;
            }
        });
    }

    _scheduleRefresh() {
        if (this._fileMonitorTimerId) {
            GLib.source_remove(this._fileMonitorTimerId);
            this._fileMonitorTimerId = 0;
        }
        this._fileMonitorTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, FILE_MONITOR_DEBOUNCE_MS, () => {
            this._fileMonitorTimerId = 0;
            if (!this._destroyed)
                this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    _scheduleTrashRefresh() {
        if (this._trashMonitorTimerId) {
            GLib.source_remove(this._trashMonitorTimerId);
            this._trashMonitorTimerId = 0;
        }
        this._trashMonitorTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TRASH_MONITOR_DEBOUNCE_MS, () => {
            this._trashMonitorTimerId = 0;
            if (!this._destroyed && this.settings.get_boolean('show-trash'))
                this.refresh();
            return GLib.SOURCE_REMOVE;
        });
    }

    async refresh() {
        if (this._destroyed)
            return;

        if (this._refreshCancellable)
            this._refreshCancellable.cancel();
        const cancellable = new Gio.Cancellable();
        this._refreshCancellable = cancellable;

        try {
            const showHidden = this.settings.get_boolean('show-hidden-files');
            const showComputer = this.settings.get_boolean('show-computer');
            const showHome = this.settings.get_boolean('show-home');
            const showTrash = this.settings.get_boolean('show-trash');
            const showVolumes = this.settings.get_boolean('show-volumes');

            const [fileInfos, trashCount] = await Promise.all([
                enumerateDesktopChildrenAsync(this._desktopDirFile, cancellable),
                showTrash ? queryTrashCount(cancellable) : Promise.resolve(0),
            ]);

            if (this._destroyed || cancellable.is_cancelled())
                return;

            this._trashCount = trashCount;
            const items = [];

            if (showComputer)
                items.push(DesktopItem.createComputerItem());
            if (showHome)
                items.push(DesktopItem.createHomeItem());
            if (showTrash)
                items.push(DesktopItem.createTrashItem(trashCount));
            if (showVolumes && this._volumeMonitor) {
                for (const mount of this._volumeMonitor.get_mounts()) {
                    if (mount.is_shadowed())
                        continue;
                    const root = mount.get_root();
                    const rootPath = root?.get_path();
                    if (rootPath === '/' || rootPath === '/boot' || rootPath === '/boot/efi')
                        continue;
                    items.push(DesktopItem.createVolumeItem(mount));
                }
            }

            for (const info of fileInfos) {
                const name = info.get_name();
                if (!name)
                    continue;
                const hidden = info.get_is_hidden() || info.get_is_backup() || name.startsWith('.');
                if (hidden && !showHidden)
                    continue;
                const childFile = this._desktopDirFile.get_child(name);
                items.push(DesktopItem.fromFileInfo(childFile, info));
            }

            this._items = items;
            this._itemsById.clear();
            for (const item of items)
                this._itemsById.set(item.id, item);

            // Prune selection for deleted items
            for (const id of [...this._selectedIds]) {
                if (!this._itemsById.has(id))
                    this._selectedIds.delete(id);
            }
            if (this._focusedId && !this._itemsById.has(this._focusedId))
                this._focusedId = null;

            this._layoutItems();
        } catch (e) {
            if (e.matches && e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.CANCELLED))
                return;
            console.warn(`[desktop-icons-win] Failed to refresh desktop: ${e.message}`);
        }
    }

    _getSortOptions() {
        return {
            sortBy: this.settings.get_string('sort-by'),
            sortOrder: this.settings.get_string('sort-order'),
            foldersFirst: this.settings.get_boolean('folders-first'),
            showFileExtensions: this.settings.get_boolean('show-file-extensions'),
        };
    }

    sortAllIconsNow() {
        // Explicitly re-packs all icons according to sort criteria and updates persisted slots
        const sorted = sortDesktopItems(this._items, this._getSortOptions());
        const startCorner = this.settings.get_string('start-corner');
        const fillDir = this.settings.get_string('fill-direction');
        const activeMonitors = this._getActiveMonitorIndices();

        this._positionStore.clear();
        const occupiedPerMonitor = new Map();
        for (const m of activeMonitors)
            occupiedPerMonitor.set(m, new Set());

        for (const item of sorted) {
            let placed = false;
            for (const m of activeMonitors) {
                const grid = this._grids.get(m);
                if (!grid)
                    continue;
                const occ = occupiedPerMonitor.get(m);
                const {cols, rows} = grid.metrics;
                const chosen = findNextFreeCell(cols, rows, startCorner, fillDir, occ);
                if (chosen) {
                    occ.add(cellKey(chosen.col, chosen.row));
                    this._positionStore.set(item.id, {monitor: m, col: chosen.col, row: chosen.row});
                    placed = true;
                    break;
                }
            }
            if (!placed && activeMonitors.length > 0) {
                const m = activeMonitors[0];
                this._positionStore.set(item.id, {monitor: m, col: 0, row: 0});
            }
        }

        this._layoutItems();
    }

    _layoutItems() {
        if (this._destroyed)
            return;

        for (const grid of this._grids.values())
            grid.clearIcons();
        this._iconActorsById.clear();

        const activeMonitors = this._getActiveMonitorIndices();
        if (activeMonitors.length === 0)
            return;

        const autoArrange = this.settings.get_boolean('auto-arrange');
        const alignToGrid = this.settings.get_boolean('align-to-grid');
        const startCorner = this.settings.get_string('start-corner');
        const fillDir = this.settings.get_string('fill-direction');
        const sortedItems = sortDesktopItems(this._items, this._getSortOptions());
        this._orderedIds = sortedItems.map(i => i.id);

        const cutState = getInternalClipboardState();
        const cutUris = new Set(cutState.action === 'cut' ? cutState.uris : []);

        const placeOnGrid = (item, monitorIndex, col, row, freeX = null, freeY = null) => {
            const grid = this._grids.get(monitorIndex) || this._grids.get(activeMonitors[0]);
            if (!grid)
                return;
            const actor = new DesktopIcon(item, this.settings, this._thumbnailer);
            actor.setSelected(this._selectedIds.has(item.id));
            actor.setFocused(this._focusedId === item.id);
            actor.setCut(Boolean(item.uri && cutUris.has(item.uri)));
            grid.addIconActor(actor, col, row, freeX, freeY);
            this._iconActorsById.set(item.id, actor);
        };

        if (autoArrange) {
            for (const item of sortedItems) {
                let placed = false;
                for (const m of activeMonitors) {
                    const grid = this._grids.get(m);
                    if (!grid)
                        continue;
                    const slot = grid.findFreeCell(startCorner, fillDir);
                    if (slot) {
                        placeOnGrid(item, m, slot.col, slot.row);
                        placed = true;
                        break;
                    }
                }
                if (!placed)
                    placeOnGrid(item, activeMonitors[0], 0, 0);
            }
            return;
        }

        // Manual placement mode:
        // Pass 1: place items with existing saved coordinates
        const unplaced = [];
        for (const item of sortedItems) {
            const saved = this._positionStore.get(item.id);
            if (!saved) {
                unplaced.push(item);
                continue;
            }
            const targetMon = this._grids.has(saved.monitor) ? saved.monitor : activeMonitors[0];
            const grid = this._grids.get(targetMon);
            if (!grid) {
                unplaced.push(item);
                continue;
            }
            const occupied = grid.getOccupiedCells();
            if (!alignToGrid && saved.x !== null && saved.y !== null) {
                placeOnGrid(item, targetMon, saved.col, saved.row, saved.x, saved.y);
            } else {
                const slot = findNearestFreeCell(
                    saved.col,
                    saved.row,
                    grid.metrics.cols,
                    grid.metrics.rows,
                    occupied
                );
                if (slot) {
                    placeOnGrid(item, targetMon, slot.col, slot.row);
                    if (slot.col !== saved.col || slot.row !== saved.row || targetMon !== saved.monitor)
                        this._positionStore.set(item.id, {monitor: targetMon, col: slot.col, row: slot.row});
                } else {
                    unplaced.push(item);
                }
            }
        }

        // Pass 2: place newly created / unsaved items
        for (const item of unplaced) {
            let placed = false;

            // Check if this item was just created via right-click "New" / "Paste" at a specific point
            if (this._pendingPlacement &&
                this._pendingPlacement.targetIds?.has(item.id) &&
                this._grids.has(this._pendingPlacement.monitorIndex)) {
                const pGrid = this._grids.get(this._pendingPlacement.monitorIndex);
                const slot = pGrid.findNearestFreeCellForStagePoint(
                    this._pendingPlacement.stageX,
                    this._pendingPlacement.stageY
                );
                if (slot) {
                    const local = pGrid.stageToLocal(this._pendingPlacement.stageX, this._pendingPlacement.stageY);
                    const dims = getCellDimensions(this.settings);
                    const freeX = Math.round(local.x - dims.cellWidth / 2);
                    const freeY = Math.round(local.y - dims.cellHeight / 2);
                    placeOnGrid(item, pGrid.monitorIndex, slot.col, slot.row, freeX, freeY);
                    this._positionStore.set(item.id, {
                        monitor: pGrid.monitorIndex,
                        col: slot.col,
                        row: slot.row,
                        x: alignToGrid ? null : freeX,
                        y: alignToGrid ? null : freeY,
                    });
                    placed = true;
                }
            }

            if (!placed) {
                for (const m of activeMonitors) {
                    const grid = this._grids.get(m);
                    if (!grid)
                        continue;
                    const slot = grid.findFreeCell(startCorner, fillDir);
                    if (slot) {
                        placeOnGrid(item, m, slot.col, slot.row);
                        this._positionStore.set(item.id, {monitor: m, col: slot.col, row: slot.row});
                        placed = true;
                        break;
                    }
                }
            }

            if (!placed) {
                placeOnGrid(item, activeMonitors[0], 0, 0);
                this._positionStore.set(item.id, {monitor: activeMonitors[0], col: 0, row: 0});
            }
        }

        this._pendingPlacement = null;
    }

    // --- Focus & Selection ---

    focusDesktop(grid = null) {
        const target = grid || this._grids.values().next().value;
        if (!target)
            return;
        try {
            if (global.display.focus_window)
                global.display.unset_input_focus(global.get_current_time());
        } catch {
            // Ignore if compositor rejects unset_input_focus
        }
        try {
            global.stage.set_key_focus(target);
        } catch {
            // Ignore focus error
        }
    }

    isSelected(id) {
        return this._selectedIds.has(id);
    }

    getSelectedIds() {
        return [...this._selectedIds];
    }

    getSelectedItems() {
        const result = [];
        for (const id of this._selectedIds) {
            const item = this._itemsById.get(id);
            if (item)
                result.push(item);
        }
        return result;
    }

    _syncSelectionVisuals() {
        for (const [id, actor] of this._iconActorsById.entries()) {
            actor.setSelected(this._selectedIds.has(id));
            actor.setFocused(this._focusedId === id);
        }
    }

    _syncCutVisuals() {
        const cutState = getInternalClipboardState();
        const cutUris = new Set(cutState.action === 'cut' ? cutState.uris : []);
        for (const actor of this._iconActorsById.values())
            actor.setCut(Boolean(actor.item.uri && cutUris.has(actor.item.uri)));
    }

    clearSelection() {
        this._selectedIds.clear();
        this._focusedId = null;
        this._anchorId = null;
        this._syncSelectionVisuals();
    }

    selectOnly(id) {
        this._selectedIds.clear();
        if (this._itemsById.has(id)) {
            this._selectedIds.add(id);
            this._focusedId = id;
            this._anchorId = id;
        }
        this._syncSelectionVisuals();
    }

    toggleSelection(id) {
        if (!this._itemsById.has(id))
            return;
        if (this._selectedIds.has(id))
            this._selectedIds.delete(id);
        else
            this._selectedIds.add(id);
        this._focusedId = id;
        this._anchorId = id;
        this._syncSelectionVisuals();
    }

    selectRangeTo(targetId, keepExisting = false) {
        if (!this._anchorId || !this._orderedIds.includes(this._anchorId)) {
            this.selectOnly(targetId);
            return;
        }
        const startIdx = this._orderedIds.indexOf(this._anchorId);
        const endIdx = this._orderedIds.indexOf(targetId);
        if (startIdx < 0 || endIdx < 0) {
            this.selectOnly(targetId);
            return;
        }
        if (!keepExisting)
            this._selectedIds.clear();
        const lo = Math.min(startIdx, endIdx);
        const hi = Math.max(startIdx, endIdx);
        for (let i = lo; i <= hi; i++)
            this._selectedIds.add(this._orderedIds[i]);
        this._focusedId = targetId;
        this._syncSelectionVisuals();
    }

    selectAll() {
        this._selectedIds.clear();
        for (const item of this._items)
            this._selectedIds.add(item.id);
        if (this._orderedIds.length > 0 && !this._focusedId)
            this._focusedId = this._orderedIds[0];
        this._syncSelectionVisuals();
    }

    setSelection(idSet) {
        this._selectedIds = new Set([...idSet].filter(id => this._itemsById.has(id)));
        if (this._selectedIds.size > 0 && (!this._focusedId || !this._selectedIds.has(this._focusedId)))
            this._focusedId = this._selectedIds.values().next().value;
        this._syncSelectionVisuals();
    }

    // --- Cross-Monitor Drag & Drop ---

    beginIconDrag(leadIcon, startX, startY) {
        this.cancelIconDrag();

        const selectedActors = [];
        for (const id of this._selectedIds) {
            const actor = this._iconActorsById.get(id);
            if (actor)
                selectedActors.push(actor);
        }
        if (!selectedActors.includes(leadIcon))
            selectedActors.unshift(leadIcon);

        const [leadStageX, leadStageY] = leadIcon.get_transformed_position();
        const grabOffsetX = startX - leadStageX;
        const grabOffsetY = startY - leadStageY;

        const draggedEntries = selectedActors.map(actor => {
            const [ax, ay] = actor.get_transformed_position();
            actor.setDragging(true);
            return {
                actor,
                item: actor.item,
                dCol: actor.gridCol - leadIcon.gridCol,
                dRow: actor.gridRow - leadIcon.gridRow,
                dX: ax - leadStageX,
                dY: ay - leadStageY,
            };
        });

        // Create floating drag ghost on Main.uiGroup
        const dims = getCellDimensions(this.settings);
        const ghost = new St.Widget({
            style_class: 'desktop-drag-ghost',
            layout_manager: new Clutter.BinLayout(),
            reactive: false,
            opacity: 230,
        });
        const ghostBox = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            x_align: Clutter.ActorAlign.CENTER,
        });
        ghostBox.add_child(new St.Icon({
            gicon: leadIcon.item.gicon,
            fallback_icon_name: leadIcon.item.isDirectory ? 'folder' : 'text-x-generic',
            icon_size: Math.min(56, dims.iconSize),
            x_align: Clutter.ActorAlign.CENTER,
        }));
        const label = new St.Label({
            text: leadIcon.item.getDisplayLabel(this.settings.get_boolean('show-file-extensions')),
            style_class: 'desktop-icon-label',
            x_align: Clutter.ActorAlign.CENTER,
        });
        label.set_width(Math.min(120, dims.cellWidth));
        ghostBox.add_child(label);
        ghost.add_child(ghostBox);

        if (draggedEntries.length > 1) {
            const badge = new St.Label({
                text: String(draggedEntries.length),
                style_class: 'desktop-drag-ghost-badge',
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.START,
                x_expand: true,
                y_expand: true,
            });
            ghost.add_child(badge);
        }

        Main.uiGroup.add_child(ghost);
        ghost.set_position(Math.round(startX - grabOffsetX), Math.round(startY - grabOffsetY));

        this._dragState = {
            leadIcon,
            draggedEntries,
            draggedIds: new Set(draggedEntries.map(e => e.item.id)),
            ghost,
            grabOffsetX,
            grabOffsetY,
            dropTargetIcon: null,
            highlightGrid: null,
        };
    }

    _findGridAtStagePoint(stageX, stageY) {
        for (const grid of this._grids.values()) {
            if (grid.containsStagePoint(stageX, stageY))
                return grid;
        }
        return null;
    }

    updateIconDrag(stageX, stageY) {
        if (!this._dragState)
            return;

        const {ghost, grabOffsetX, grabOffsetY, draggedIds} = this._dragState;
        ghost.set_position(Math.round(stageX - grabOffsetX), Math.round(stageY - grabOffsetY));

        // Clear previous highlights
        if (this._dragState.dropTargetIcon) {
            this._dragState.dropTargetIcon.setDropTarget(false);
            this._dragState.dropTargetIcon = null;
        }
        if (this._dragState.highlightGrid) {
            this._dragState.highlightGrid.clearDropCellHighlight();
            this._dragState.highlightGrid = null;
        }

        const grid = this._findGridAtStagePoint(stageX, stageY);
        if (!grid)
            return;

        const targetIcon = grid.getIconAtStageCoords(stageX, stageY);
        const hasRealDragged = this._dragState.draggedEntries.some(e => e.item.isRealFile);

        if (targetIcon && !draggedIds.has(targetIcon.item.id) && targetIcon.item.canDropFilesInto && hasRealDragged) {
            targetIcon.setDropTarget(true);
            this._dragState.dropTargetIcon = targetIcon;
            return;
        }

        if (!this.settings.get_boolean('auto-arrange') && this.settings.get_boolean('align-to-grid')) {
            const dims = getCellDimensions(this.settings);
            const leadCenterStageX = stageX - grabOffsetX + dims.cellWidth / 2;
            const leadCenterStageY = stageY - grabOffsetY + dims.cellHeight / 2;
            const slot = grid.findNearestFreeCellForStagePoint(leadCenterStageX, leadCenterStageY, draggedIds);
            if (slot) {
                grid.showDropCellHighlight(slot.col, slot.row);
                this._dragState.highlightGrid = grid;
            }
        }
    }

    async endIconDrag(stageX, stageY, copyMode = false) {
        if (!this._dragState)
            return;

        const state = this._dragState;
        this._cleanupDragVisuals();

        const grid = this._findGridAtStagePoint(stageX, stageY);
        if (!grid)
            return;

        const targetIcon = grid.getIconAtStageCoords(stageX, stageY);
        const draggedItems = state.draggedEntries.map(e => e.item);
        const realDragged = draggedItems.filter(i => i.isRealFile);

        // 1. Dropped onto a folder / Trash / Home / Volume / .desktop App
        if (targetIcon && !state.draggedIds.has(targetIcon.item.id) && targetIcon.item.canDropFilesInto && realDragged.length > 0) {
            const target = targetIcon.item;
            try {
                if (target.kind === ITEM_KIND.TRASH) {
                    await trashItems(realDragged);
                    this.refresh();
                    return;
                }
                if (target.isDesktopFile && target.isTrustedLauncher && target.desktopAppInfo) {
                    openItem(target, realDragged.map(i => i.file).filter(Boolean));
                    return;
                }
                if (target.isDirectory && target.file) {
                    const uris = realDragged.map(i => i.uri);
                    if (copyMode)
                        await copyUrisToDirectory(uris, target.file);
                    else
                        await moveUrisToDirectory(uris, target.file);
                    this.refresh();
                    return;
                }
            } catch (e) {
                Main.notifyError(_('Operation failed'), e.message);
                return;
            }
        }

        // 2. Reposition icons on the desktop
        if (this.settings.get_boolean('auto-arrange'))
            return;

        const alignToGrid = this.settings.get_boolean('align-to-grid');
        const local = grid.stageToLocal(stageX, stageY);
        const dims = getCellDimensions(this.settings);
        const baseX = Math.round(local.x - state.grabOffsetX);
        const baseY = Math.round(local.y - state.grabOffsetY);
        const baseCell = coordsToCell(baseX + dims.cellWidth / 2, baseY + dims.cellHeight / 2, grid.metrics);

        const occupied = grid.getOccupiedCells(state.draggedIds);

        for (const entry of state.draggedEntries) {
            const desiredCol = baseCell.col + entry.dCol;
            const desiredRow = baseCell.row + entry.dRow;
            const freeSlot = findNearestFreeCell(
                desiredCol,
                desiredRow,
                grid.metrics.cols,
                grid.metrics.rows,
                occupied
            ) || {col: 0, row: 0};

            occupied.add(cellKey(freeSlot.col, freeSlot.row));

            const freeX = alignToGrid
                ? null
                : Math.max(4, Math.min(grid.workArea.width - dims.cellWidth - 4, baseX + entry.dX));
            const freeY = alignToGrid
                ? null
                : Math.max(4, Math.min(grid.workArea.height - dims.cellHeight - 4, baseY + entry.dY));

            this._positionStore.set(entry.item.id, {
                monitor: grid.monitorIndex,
                col: freeSlot.col,
                row: freeSlot.row,
                x: freeX,
                y: freeY,
            });
        }

        this._layoutItems();
    }

    cancelIconDrag() {
        if (!this._dragState)
            return;
        this._cleanupDragVisuals();
    }

    _cleanupDragVisuals() {
        const state = this._dragState;
        this._dragState = null;
        if (!state)
            return;

        for (const entry of state.draggedEntries) {
            try {
                entry.actor.setDragging(false);
            } catch {
                // Actor may already be destroyed
            }
        }
        if (state.dropTargetIcon) {
            try {
                state.dropTargetIcon.setDropTarget(false);
            } catch {
                // Ignore
            }
        }
        if (state.highlightGrid) {
            try {
                state.highlightGrid.clearDropCellHighlight();
            } catch {
                // Ignore
            }
        }
        if (state.ghost)
            state.ghost.destroy();
    }

    // --- Context Menus ---

    closeContextMenu() {
        this._menuController.close();
    }

    openDesktopContextMenu(stageX, stageY, monitorIndex) {
        this._menuController.openDesktopMenu(stageX, stageY, monitorIndex);
    }

    openIconContextMenu(stageX, stageY, primaryItem) {
        const selected = this.getSelectedItems();
        const items = selected.length > 0 ? selected : [primaryItem];
        this._menuController.openIconMenu(stageX, stageY, primaryItem, items);
    }

    openPreferences() {
        try {
            this._extension.openPreferences();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    // --- Keyboard Navigation & Windows Explorer Shortcuts ---

    handleKeyPress(symbol, state, unichar) {
        if (!this.settings.get_boolean('show-desktop-icons'))
            return Clutter.EVENT_PROPAGATE;

        const ctrl = Boolean(state & Clutter.ModifierType.CONTROL_MASK);
        const shift = Boolean(state & Clutter.ModifierType.SHIFT_MASK);
        const alt = Boolean(state & Clutter.ModifierType.MOD1_MASK);

        if (symbol === Clutter.KEY_Escape) {
            this.closeContextMenu();
            this.clearSelection();
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_F5) {
            this.refresh();
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_F2) {
            const selected = this.getSelectedItems();
            if (selected.length === 1 && selected[0].isRealFile)
                this.promptRename(selected[0]);
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Delete || symbol === Clutter.KEY_KP_Delete) {
            if (shift)
                this.promptDeletePermanently();
            else
                this.trashSelection();
            return Clutter.EVENT_STOP;
        }

        if (symbol === Clutter.KEY_Return || symbol === Clutter.KEY_KP_Enter || symbol === Clutter.KEY_ISO_Enter) {
            const selected = this.getSelectedItems();
            if (selected.length > 0) {
                if (alt)
                    this.showProperties(selected);
                else
                    this.openItems(selected);
                return Clutter.EVENT_STOP;
            }
        }

        if (ctrl && !alt) {
            if (symbol === Clutter.KEY_a || symbol === Clutter.KEY_A) {
                this.selectAll();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_c || symbol === Clutter.KEY_C) {
                this.copySelection();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_x || symbol === Clutter.KEY_X) {
                this.cutSelection();
                return Clutter.EVENT_STOP;
            }
            if (symbol === Clutter.KEY_v || symbol === Clutter.KEY_V) {
                this.pasteFromClipboard();
                return Clutter.EVENT_STOP;
            }
            if (shift && (symbol === Clutter.KEY_n || symbol === Clutter.KEY_N)) {
                this.promptNewFolder();
                return Clutter.EVENT_STOP;
            }
        }

        // Spatial Arrow-Key Navigation
        const arrowMap = {
            [Clutter.KEY_Left]: 'left',
            [Clutter.KEY_Right]: 'right',
            [Clutter.KEY_Up]: 'up',
            [Clutter.KEY_Down]: 'down',
        };
        if (arrowMap[symbol]) {
            this._navigateByArrow(arrowMap[symbol], shift);
            return Clutter.EVENT_STOP;
        }

        // Type-ahead filename jump
        if (!ctrl && !alt && unichar && GLib.unichar_isgraph(unichar)) {
            this._handleTypeAhead(unichar);
            return Clutter.EVENT_STOP;
        }

        return Clutter.EVENT_PROPAGATE;
    }

    _navigateByArrow(direction, extendSelection) {
        if (this._iconActorsById.size === 0)
            return;

        if (!this._focusedId || !this._iconActorsById.has(this._focusedId)) {
            const firstId = this._orderedIds[0];
            if (firstId)
                this.selectOnly(firstId);
            return;
        }

        const currentActor = this._iconActorsById.get(this._focusedId);
        const [cx, cy] = currentActor.get_transformed_position();
        const candidates = [];
        for (const [id, actor] of this._iconActorsById.entries()) {
            const [ax, ay] = actor.get_transformed_position();
            candidates.push({id, x: ax, y: ay});
        }

        const neighbor = findSpatialNeighbor({id: this._focusedId, x: cx, y: cy}, direction, candidates);
        if (!neighbor)
            return;

        if (extendSelection)
            this.selectRangeTo(neighbor.id, true);
        else
            this.selectOnly(neighbor.id);
    }

    _handleTypeAhead(char) {
        if (this._typeAheadTimerId) {
            GLib.source_remove(this._typeAheadTimerId);
            this._typeAheadTimerId = 0;
        }
        this._typeAheadText += char.toLowerCase();
        this._typeAheadTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TYPEAHEAD_RESET_MS, () => {
            this._typeAheadTimerId = 0;
            this._typeAheadText = '';
            return GLib.SOURCE_REMOVE;
        });

        const showExt = this.settings.get_boolean('show-file-extensions');
        const match = this._items.find(item =>
            item.getDisplayLabel(showExt).toLowerCase().startsWith(this._typeAheadText)
        );
        if (match)
            this.selectOnly(match.id);
    }

    // --- Actions ---

    openItems(items) {
        const extPath = this._extension?.path || null;
        for (const item of items) {
            try {
                openItem(item, null, extPath);
            } catch (e) {
                if (e.code === 'UNTRUSTED_LAUNCHER') {
                    Main.notify(
                        _('Untrusted launcher'),
                        _('Right-click and choose "Allow Launching" to trust this shortcut.')
                    );
                } else {
                    Main.notifyError(format('Could not open "%s"', item.rawDisplayName || item.fileName), e.message);
                }
            }
        }
    }

    openOtherLocations() {
        try {
            openOtherLocationsInFiles();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    openDisks() {
        try {
            if (!openDisksUtility())
                openOtherLocationsInFiles();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    openItemsWithApp(items, appInfo) {
        try {
            openItemsWithApp(items, appInfo);
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    runExecutable(item) {
        try {
            runExecutableItem(item);
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    openDesktopInFiles() {
        try {
            openFolderInFiles(this.desktopDirPath);
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    openDirectoryInTerminal(dirPath) {
        try {
            const customCmd = this.settings.get_string('terminal-command');
            const ok = openInTerminal(dirPath, customCmd);
            if (!ok)
                Main.notifyError(_('Could not open terminal'), _('No supported terminal emulator was found.'));
        } catch (e) {
            Main.notifyError(_('Could not open terminal'), e.message);
        }
    }

    async toggleDesktopFileTrust(item) {
        if (!item.file)
            return;
        try {
            await setDesktopFileTrusted(item.file, !item.isTrustedLauncher);
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    copySelection() {
        const items = this.getSelectedItems().filter(i => i.isRealFile);
        if (items.length === 0)
            return;
        setClipboardFiles(St.Clipboard.get_default(), 'copy', items);
        this._syncCutVisuals();
    }

    cutSelection() {
        const items = this.getSelectedItems().filter(i => i.isRealFile);
        if (items.length === 0)
            return;
        setClipboardFiles(St.Clipboard.get_default(), 'cut', items);
        this._syncCutVisuals();
    }

    copyItemPath(item) {
        if (!item.path)
            return;
        copyTextToClipboard(St.Clipboard.get_default(), item.path);
        Main.notify(_('Desktop Icons'), _('Path copied to clipboard'));
        this._syncCutVisuals();
    }

    async pasteFromClipboard(stageX = null, stageY = null, monitorIndex = null) {
        try {
            const data = await getClipboardFilesAsync(St.Clipboard.get_default());
            if (!data || data.uris.length === 0)
                return;

            let createdFiles;
            if (data.action === 'cut') {
                createdFiles = await moveUrisToDirectory(data.uris, this._desktopDirFile);
                clearInternalCutState();
            } else {
                createdFiles = await copyUrisToDirectory(data.uris, this._desktopDirFile);
            }

            if (stageX !== null && stageY !== null && monitorIndex !== null && createdFiles.length > 0) {
                this._pendingPlacement = {
                    stageX,
                    stageY,
                    monitorIndex,
                    targetIds: new Set(createdFiles.map(f => `file:${f.get_basename()}`)),
                };
            }
            this._syncCutVisuals();
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    async duplicateSelection() {
        const items = this.getSelectedItems().filter(i => i.isRealFile);
        if (items.length === 0)
            return;
        try {
            await duplicateItems(items, this._desktopDirFile);
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    async createSymlinkForItem(item) {
        try {
            await createSymlink(item, this._desktopDirFile);
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    async compressSelection() {
        const items = this.getSelectedItems().filter(i => i.isRealFile);
        if (items.length === 0)
            return;
        try {
            const dest = await compressItemsToZip(items, this._desktopDirFile);
            if (dest)
                Main.notify(_('Archive created'), dest.get_basename());
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    async extractArchive(item) {
        try {
            const destDir = await extractArchiveHere(item, this._desktopDirFile);
            if (destDir)
                Main.notify(_('Archive extracted'), destDir.get_basename());
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    async ejectVolume(item) {
        if (!item.mount)
            return;
        try {
            await ejectOrUnmountMount(item.mount);
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    // --- Dialog-driven Actions ---

    promptNewFolder(stageX = null, stageY = null, monitorIndex = null) {
        const defaultName = resolveUniqueChildFile(this._desktopDirFile, _('Unnamed Folder'), true).get_basename();
        const dialog = new TextInputDialog({
            title: _('New Folder'),
            subtitle: _('Enter a name for the new folder:'),
            initialValue: defaultName,
            isDirectory: true,
            confirmLabel: _('Create'),
            validate: name => {
                if (this._desktopDirFile.get_child(name).query_exists(null))
                    return _('An item with this name already exists.');
                return null;
            },
            onConfirm: async name => {
                try {
                    const created = await createFolder(this._desktopDirFile, name);
                    if (stageX !== null && stageY !== null && monitorIndex !== null) {
                        this._pendingPlacement = {
                            stageX,
                            stageY,
                            monitorIndex,
                            targetIds: new Set([`file:${created.get_basename()}`]),
                        };
                    }
                    await this.refresh();
                    this.selectOnly(`file:${created.get_basename()}`);
                } catch (e) {
                    Main.notifyError(_('Operation failed'), e.message);
                }
            },
        });
        dialog.open();
    }

    promptNewDocument(kind = 'txt', stageX = null, stageY = null, monitorIndex = null) {
        const isMd = kind === 'md';
        const baseDefault = isMd ? _('New Document.md') : _('New Text Document.txt');
        const defaultName = resolveUniqueChildFile(this._desktopDirFile, baseDefault, false).get_basename();

        const dialog = new TextInputDialog({
            title: isMd ? _('New Markdown Document') : _('New Text Document'),
            subtitle: _('Enter a filename:'),
            initialValue: defaultName,
            selectStemOnly: true,
            isDirectory: false,
            confirmLabel: _('Create'),
            validate: name => {
                if (this._desktopDirFile.get_child(name).query_exists(null))
                    return _('An item with this name already exists.');
                return null;
            },
            onConfirm: async name => {
                try {
                    const created = await createEmptyFile(this._desktopDirFile, name, '');
                    if (stageX !== null && stageY !== null && monitorIndex !== null) {
                        this._pendingPlacement = {
                            stageX,
                            stageY,
                            monitorIndex,
                            targetIds: new Set([`file:${created.get_basename()}`]),
                        };
                    }
                    await this.refresh();
                    this.selectOnly(`file:${created.get_basename()}`);
                } catch (e) {
                    Main.notifyError(_('Operation failed'), e.message);
                }
            },
        });
        dialog.open();
    }

    async createItemFromTemplate(templateFile, stageX = null, stageY = null, monitorIndex = null) {
        try {
            const created = await createFromTemplate(this._desktopDirFile, templateFile);
            if (stageX !== null && stageY !== null && monitorIndex !== null) {
                this._pendingPlacement = {
                    stageX,
                    stageY,
                    monitorIndex,
                    targetIds: new Set([`file:${created.get_basename()}`]),
                };
            }
            await this.refresh();
            this.selectOnly(`file:${created.get_basename()}`);
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    promptNewAppShortcut(stageX = null, stageY = null, monitorIndex = null) {
        const dialog = new AppPickerDialog({
            onSelect: async appInfo => {
                try {
                    const created = await createAppShortcut(this._desktopDirFile, appInfo);
                    if (stageX !== null && stageY !== null && monitorIndex !== null) {
                        this._pendingPlacement = {
                            stageX,
                            stageY,
                            monitorIndex,
                            targetIds: new Set([`file:${created.get_basename()}`]),
                        };
                    }
                    Main.notify(_('Shortcut created'), appInfo.get_display_name() || created.get_basename());
                    await this.refresh();
                    this.selectOnly(`file:${created.get_basename()}`);
                } catch (e) {
                    Main.notifyError(_('Operation failed'), e.message);
                }
            },
        });
        dialog.open();
    }

    promptNewUrlShortcut(stageX = null, stageY = null, monitorIndex = null) {
        const dialog = new UrlShortcutDialog({
            onConfirm: async (title, url) => {
                try {
                    const created = await createUrlShortcut(this._desktopDirFile, title, url);
                    if (stageX !== null && stageY !== null && monitorIndex !== null) {
                        this._pendingPlacement = {
                            stageX,
                            stageY,
                            monitorIndex,
                            targetIds: new Set([`file:${created.get_basename()}`]),
                        };
                    }
                    Main.notify(_('Shortcut created'), title);
                    await this.refresh();
                    this.selectOnly(`file:${created.get_basename()}`);
                } catch (e) {
                    Main.notifyError(_('Operation failed'), e.message);
                }
            },
        });
        dialog.open();
    }

    promptRename(item) {
        if (!item.isRealFile)
            return;
        const oldId = item.id;
        const oldName = item.fileName;

        const dialog = new TextInputDialog({
            title: format('Rename "%s"', oldName),
            subtitle: _('Enter a new name:'),
            initialValue: oldName,
            selectStemOnly: !item.isDirectory,
            isDirectory: item.isDirectory,
            confirmLabel: _('Rename'),
            validate: name => {
                if (name !== oldName && this._desktopDirFile.get_child(name).query_exists(null))
                    return _('An item with this name already exists.');
                return null;
            },
            onConfirm: async newName => {
                if (newName === oldName)
                    return;
                try {
                    await renameItem(item, newName);
                    const newId = `file:${newName}`;
                    this._positionStore.rename(oldId, newId);
                    await this.refresh();
                    this.selectOnly(newId);
                } catch (e) {
                    Main.notifyError(_('Operation failed'), e.message);
                }
            },
        });
        dialog.open();
    }

    async trashSelection() {
        const items = this.getSelectedItems().filter(i => i.isRealFile);
        if (items.length === 0)
            return;
        try {
            await trashItems(items);
            for (const item of items)
                this._positionStore.delete(item.id);
            this.clearSelection();
            this.refresh();
        } catch (e) {
            Main.notifyError(_('Operation failed'), e.message);
        }
    }

    promptDeletePermanently() {
        const items = this.getSelectedItems().filter(i => i.isRealFile);
        if (items.length === 0)
            return;

        const executeDelete = async () => {
            try {
                await deleteItemsPermanently(items);
                for (const item of items)
                    this._positionStore.delete(item.id);
                this.clearSelection();
                this.refresh();
            } catch (e) {
                Main.notifyError(_('Operation failed'), e.message);
            }
        };

        if (!this.settings.get_boolean('confirm-delete')) {
            executeDelete();
            return;
        }

        const msg = items.length === 1
            ? format('Are you sure you want to permanently delete "%s"? This cannot be undone.', items[0].fileName)
            : format('Are you sure you want to permanently delete %d selected items? This cannot be undone.', items.length);

        const dialog = new ConfirmDialog({
            title: _('Delete Permanently'),
            message: msg,
            confirmLabel: _('Delete'),
            onConfirm: executeDelete,
        });
        dialog.open();
    }

    promptEmptyTrash() {
        const executeEmpty = async () => {
            try {
                await emptyTrash();
                Main.notify(_('Desktop Icons'), _('Trash emptied'));
                this.refresh();
            } catch (e) {
                Main.notifyError(_('Operation failed'), e.message);
            }
        };

        if (!this.settings.get_boolean('confirm-empty-trash')) {
            executeEmpty();
            return;
        }

        const dialog = new ConfirmDialog({
            title: _('Empty Trash'),
            message: _('Are you sure you want to permanently empty the Trash? All items in the Trash will be lost.'),
            confirmLabel: _('Empty Trash'),
            onConfirm: executeEmpty,
        });
        dialog.open();
    }

    showProperties(items) {
        if (!items || items.length === 0)
            return;
        const dialog = new PropertiesDialog({
            items,
            onPermissionsChanged: () => this.refresh(),
        });
        dialog.open();
    }

    // --- Clean Teardown ---

    destroy() {
        this._destroyed = true;

        this.cancelIconDrag();
        this.closeContextMenu();

        if (this._refreshCancellable) {
            this._refreshCancellable.cancel();
            this._refreshCancellable = null;
        }

        for (const timerKey of ['_fileMonitorTimerId', '_trashMonitorTimerId', '_relayoutTimerId', '_typeAheadTimerId']) {
            if (this[timerKey]) {
                GLib.source_remove(this[timerKey]);
                this[timerKey] = 0;
            }
        }

        for (const {obj, id} of this._signalConnections) {
            try {
                obj.disconnect(id);
            } catch {
                // Ignore if object already disposed
            }
        }
        this._signalConnections = [];

        if (this._desktopMonitor) {
            this._desktopMonitor.cancel();
            this._desktopMonitor = null;
        }
        if (this._trashMonitor) {
            this._trashMonitor.cancel();
            this._trashMonitor = null;
        }
        this._volumeMonitor = null;

        for (const grid of this._grids.values())
            grid.destroy();
        this._grids.clear();
        this._iconActorsById.clear();

        if (this._root) {
            this._root.destroy();
            this._root = null;
        }

        this._menuController.destroy();
        this._thumbnailer.destroy();
        this._positionStore.destroy();
        this.settings = null;
    }
}
