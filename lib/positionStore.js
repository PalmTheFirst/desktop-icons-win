// Persistent JSON store for desktop icon grid coordinates and free positions.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const SAVE_DEBOUNCE_MS = 400;

export class PositionStore {
    constructor(storeDir = null) {
        const baseDir = storeDir || GLib.build_filenamev([
            GLib.get_user_data_dir(),
            'desktop-icons-win',
        ]);
        this._dirPath = baseDir;
        this._filePath = GLib.build_filenamev([baseDir, 'positions.json']);
        this._positions = new Map(); // id -> { monitor: number, col: number, row: number, x?: number, y?: number }
        this._saveTimerId = 0;
        this._dirty = false;
        this.load();
    }

    load() {
        this._positions.clear();
        try {
            const file = Gio.File.new_for_path(this._filePath);
            if (!file.query_exists(null))
                return;

            const [ok, contents] = file.load_contents(null);
            if (!ok || !contents)
                return;

            const text = new TextDecoder('utf-8').decode(contents);
            const parsed = JSON.parse(text);
            if (parsed && typeof parsed === 'object' && parsed.items && typeof parsed.items === 'object') {
                for (const [key, value] of Object.entries(parsed.items)) {
                    if (value && typeof value.col === 'number' && typeof value.row === 'number') {
                        this._positions.set(key, {
                            monitor: typeof value.monitor === 'number' ? value.monitor : 0,
                            col: value.col,
                            row: value.row,
                            x: typeof value.x === 'number' ? value.x : null,
                            y: typeof value.y === 'number' ? value.y : null,
                        });
                    }
                }
            }
        } catch (e) {
            console.warn(`[desktop-icons-win] Failed to load icon positions: ${e.message}`);
        }
    }

    get(id) {
        return this._positions.get(id) ?? null;
    }

    set(id, pos) {
        if (!id || !pos)
            return;
        this._positions.set(id, {
            monitor: typeof pos.monitor === 'number' ? pos.monitor : 0,
            col: Math.max(0, Math.round(pos.col)),
            row: Math.max(0, Math.round(pos.row)),
            x: typeof pos.x === 'number' ? Math.round(pos.x) : null,
            y: typeof pos.y === 'number' ? Math.round(pos.y) : null,
        });
        this._scheduleSave();
    }

    rename(oldId, newId) {
        if (!oldId || !newId || oldId === newId)
            return;
        const pos = this._positions.get(oldId);
        if (pos) {
            this._positions.set(newId, {...pos});
            this._positions.delete(oldId);
            this._scheduleSave();
        }
    }

    delete(id) {
        if (this._positions.delete(id))
            this._scheduleSave();
    }

    clear() {
        this._positions.clear();
        this._scheduleSave();
    }

    pruneMissing(validIdsSet) {
        let changed = false;
        for (const id of [...this._positions.keys()]) {
            if (!validIdsSet.has(id)) {
                this._positions.delete(id);
                changed = true;
            }
        }
        if (changed)
            this._scheduleSave();
    }

    _scheduleSave() {
        this._dirty = true;
        if (this._saveTimerId) {
            GLib.source_remove(this._saveTimerId);
            this._saveTimerId = 0;
        }
        this._saveTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT_IDLE, SAVE_DEBOUNCE_MS, () => {
            this._saveTimerId = 0;
            this.saveNow();
            return GLib.SOURCE_REMOVE;
        });
    }

    saveNow() {
        if (!this._dirty)
            return;
        this._dirty = false;
        try {
            GLib.mkdir_with_parents(this._dirPath, 0o755);
            const payload = {
                version: 1,
                items: Object.fromEntries(this._positions.entries()),
            };
            const encoded = new TextEncoder().encode(JSON.stringify(payload, null, 2));
            const file = Gio.File.new_for_path(this._filePath);
            file.replace_contents(
                encoded,
                null,
                false,
                Gio.FileCreateFlags.REPLACE_DESTINATION,
                null
            );
        } catch (e) {
            console.warn(`[desktop-icons-win] Failed to save icon positions: ${e.message}`);
        }
    }

    destroy() {
        if (this._saveTimerId) {
            GLib.source_remove(this._saveTimerId);
            this._saveTimerId = 0;
        }
        this.saveNow();
    }
}
