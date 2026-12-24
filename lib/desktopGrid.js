// Per-monitor desktop grid container handling icon layout, rubber-band selection, and gestures.
import Clutter from 'gi://Clutter';
import GObject from 'gi://GObject';
import St from 'gi://St';

import {
    DOUBLE_CLICK_MAX_DISTANCE,
    DOUBLE_CLICK_TIMEOUT_MS,
    DRAG_THRESHOLD_PX,
    getCellDimensions,
} from './constants.js';
import {
    cellKey,
    cellToCoords,
    computeGridMetrics,
    coordsToCell,
    findNearestFreeCell,
    findNextFreeCell,
    rectsIntersect,
} from './gridMath.js';

export const DesktopGrid = GObject.registerClass(
class DesktopGrid extends St.Widget {
    _init(monitorIndex, workArea, manager) {
        super._init({
            name: `desktop-icons-grid-${monitorIndex}`,
            style_class: 'desktop-icons-grid',
            reactive: true,
            can_focus: true,
            clip_to_allocation: true,
            x: workArea.x,
            y: workArea.y,
            width: workArea.width,
            height: workArea.height,
        });

        this.monitorIndex = monitorIndex;
        this.workArea = {...workArea};
        this._manager = manager;
        this._icons = new Map(); // item.id -> DesktopIcon
        this._metrics = null;
        this._iconsVisible = true;

        // Click / double-click tracking
        this._pressState = null;
        this._lastClickTime = 0;
        this._lastClickItemId = null;
        this._lastClickX = 0;
        this._lastClickY = 0;

        // Rubber-band (lasso) state
        this._rubberBandActive = false;
        this._rubberStartX = 0;
        this._rubberStartY = 0;
        this._rubberInitialSelection = new Set();
        this._rubberCtrlHeld = false;

        // Drag state flag
        this._draggingIcons = false;

        // Sub-layers
        this._dropCellHighlight = new St.Widget({
            style_class: 'desktop-drop-cell-highlight',
            visible: false,
            reactive: false,
        });
        this.add_child(this._dropCellHighlight);

        this._iconsLayer = new St.Widget({
            name: `desktop-icons-layer-${monitorIndex}`,
            reactive: false,
            x: 0,
            y: 0,
            width: workArea.width,
            height: workArea.height,
        });
        this.add_child(this._iconsLayer);

        this._rubberBand = new St.Widget({
            style_class: 'desktop-rubber-band',
            visible: false,
            reactive: false,
        });
        this.add_child(this._rubberBand);

        this._recomputeMetrics();
        this._setupGestures();
    }

    get metrics() {
        return this._metrics;
    }

    get iconsMap() {
        return this._icons;
    }

    updateWorkArea(workArea) {
        this.workArea = {...workArea};
        this.set_position(workArea.x, workArea.y);
        this.set_size(workArea.width, workArea.height);
        this._iconsLayer.set_size(workArea.width, workArea.height);
        this._recomputeMetrics();
    }

    _recomputeMetrics() {
        const dims = getCellDimensions(this._manager.settings);
        this._dims = dims;
        this._metrics = computeGridMetrics(
            this.workArea.width,
            this.workArea.height,
            dims.cellWidth,
            dims.cellHeight,
            dims.spacing
        );
    }

    setIconsVisible(visible) {
        this._iconsVisible = Boolean(visible);
        this._iconsLayer.visible = this._iconsVisible;
        if (!this._iconsVisible)
            this.clearDropCellHighlight();
    }

    addIconActor(iconActor, col, row, freeX = null, freeY = null) {
        this._recomputeMetrics();
        iconActor.applyDimensions(this._dims);
        iconActor.setGridPosition(this.monitorIndex, col, row);

        const coords = (freeX !== null && freeY !== null && !this._manager.settings.get_boolean('align-to-grid'))
            ? {
                x: Math.max(4, Math.min(this.workArea.width - this._dims.cellWidth - 4, freeX)),
                y: Math.max(4, Math.min(this.workArea.height - this._dims.cellHeight - 4, freeY)),
            }
            : cellToCoords(col, row, this._metrics);

        iconActor.set_position(coords.x, coords.y);
        this._iconsLayer.add_child(iconActor);
        this._icons.set(iconActor.item.id, iconActor);
    }

    clearIcons() {
        for (const actor of this._icons.values())
            actor.destroy();
        this._icons.clear();
    }

    getOccupiedCells(excludeIds = null) {
        const occupied = new Set();
        for (const [id, actor] of this._icons.entries()) {
            if (excludeIds && excludeIds.has(id))
                continue;
            occupied.add(cellKey(actor.gridCol, actor.gridRow));
        }
        return occupied;
    }

    findFreeCell(startCorner, fillDirection, excludeIds = null) {
        return findNextFreeCell(
            this._metrics.cols,
            this._metrics.rows,
            startCorner,
            fillDirection,
            this.getOccupiedCells(excludeIds)
        );
    }

    findNearestFreeCellForStagePoint(stageX, stageY, excludeIds = null) {
        const localX = stageX - this.workArea.x;
        const localY = stageY - this.workArea.y;
        const {col, row} = coordsToCell(localX, localY, this._metrics);
        return findNearestFreeCell(
            col,
            row,
            this._metrics.cols,
            this._metrics.rows,
            this.getOccupiedCells(excludeIds)
        );
    }

    stageToLocal(stageX, stageY) {
        return {
            x: stageX - this.workArea.x,
            y: stageY - this.workArea.y,
        };
    }

    containsStagePoint(stageX, stageY) {
        return stageX >= this.workArea.x &&
            stageX < this.workArea.x + this.workArea.width &&
            stageY >= this.workArea.y &&
            stageY < this.workArea.y + this.workArea.height;
    }

    getIconAtStageCoords(stageX, stageY) {
        if (!this._iconsVisible)
            return null;
        const {x, y} = this.stageToLocal(stageX, stageY);
        const children = this._iconsLayer.get_children();
        // Iterate top-to-bottom so topmost icon wins on overlap
        for (let i = children.length - 1; i >= 0; i--) {
            const actor = children[i];
            if (!actor.visible)
                continue;
            const ax = actor.x;
            const ay = actor.y;
            const aw = actor.width;
            const ah = actor.height;
            if (x >= ax && x <= ax + aw && y >= ay && y <= ay + ah)
                return actor;
        }
        return null;
    }

    showDropCellHighlight(col, row) {
        if (!this._iconsVisible)
            return;
        const coords = cellToCoords(col, row, this._metrics);
        this._dropCellHighlight.set_position(coords.x, coords.y);
        this._dropCellHighlight.set_size(this._dims.cellWidth, this._dims.cellHeight);
        this._dropCellHighlight.show();
    }

    clearDropCellHighlight() {
        this._dropCellHighlight.hide();
    }

    // --- Gestures & Input Handling (GNOME Shell 51 Clutter Gestures) ---

    _setupGestures() {
        // 1. Primary click (select / double-click / single-click open)
        this._primaryClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_PRIMARY,
            cancel_threshold: DRAG_THRESHOLD_PX,
        });
        this._primaryClick.connect('notify::pressed', () => {
            if (this._primaryClick.pressed)
                this._onPrimaryPress();
        });
        this._primaryClick.connect('recognize', () => {
            this._onPrimaryClickRelease();
        });
        this.add_action(this._primaryClick);

        // 2. Primary drag (icon drag OR rubber-band lasso selection)
        this._panGesture = new Clutter.PanGesture({
            required_button: Clutter.BUTTON_PRIMARY,
            begin_threshold: DRAG_THRESHOLD_PX,
        });
        this._panGesture.connect('recognize', () => this._onPanBegin());
        this._panGesture.connect('pan-update', () => this._onPanUpdate());
        this._panGesture.connect('end', () => this._onPanEnd());
        this._panGesture.connect('cancel', () => this._onPanCancel());
        this.add_action(this._panGesture);

        // 3. Secondary right-click (Windows-style context menu)
        this._secondaryClick = new Clutter.ClickGesture({
            required_button: Clutter.BUTTON_SECONDARY,
            recognize_on_press: true,
        });
        this._secondaryClick.connect('recognize', () => {
            const {x, y} = this._secondaryClick.get_coords_abs();
            this._onContextMenuRequest(x, y);
        });
        this.add_action(this._secondaryClick);

        // 4. Touch long-press (context menu)
        this._longPress = new Clutter.LongPressGesture({
            required_button: Clutter.BUTTON_PRIMARY,
        });
        this._longPress.connect('recognize', () => {
            if (this._draggingIcons || this._rubberBandActive)
                return;
            const {x, y} = this._longPress.get_coords_abs();
            this._onContextMenuRequest(x, y);
        });
        this.add_action(this._longPress);

        // 5. Keyboard navigation & shortcuts
        this._keyController = new Clutter.KeyController();
        this._keyController.connect('key-press', () => {
            const [, symbol, , unichar] = this._keyController.get_key();
            const [, pressed, latched, locked] = this._keyController.get_state();
            const state = pressed | latched | locked;
            return this._manager.handleKeyPress(symbol, state, unichar);
        });
        this.add_action(this._keyController);
    }

    _onPrimaryPress() {
        const [stageX, stageY, mods] = global.get_pointer();
        const ctrl = Boolean(mods & Clutter.ModifierType.CONTROL_MASK);
        const shift = Boolean(mods & Clutter.ModifierType.SHIFT_MASK);

        this._manager.closeContextMenu();
        this._manager.focusDesktop(this);

        const hitIcon = this.getIconAtStageCoords(stageX, stageY);
        const now = Date.now();

        this._pressState = {
            stageX,
            stageY,
            ctrl,
            shift,
            hitIcon,
            wasSelected: hitIcon ? this._manager.isSelected(hitIcon.item.id) : false,
            doubleClickHandled: false,
        };

        if (hitIcon) {
            const itemId = hitIcon.item.id;
            const isDoubleClick = !ctrl && !shift &&
                this._lastClickItemId === itemId &&
                (now - this._lastClickTime) <= DOUBLE_CLICK_TIMEOUT_MS &&
                Math.hypot(stageX - this._lastClickX, stageY - this._lastClickY) <= DOUBLE_CLICK_MAX_DISTANCE;

            if (isDoubleClick) {
                this._pressState.doubleClickHandled = true;
                this._lastClickTime = 0;
                this._lastClickItemId = null;
                this._manager.selectOnly(itemId);
                this._manager.openItems([hitIcon.item]);
                return;
            }

            if (shift) {
                this._manager.selectRangeTo(itemId, ctrl);
            } else if (ctrl) {
                // Defer toggle to release so Ctrl+drag still works smoothly
            } else if (!this._pressState.wasSelected) {
                // Immediately select unselected icon on mouse-down (Windows behavior)
                this._manager.selectOnly(itemId);
            }
        } else if (!ctrl && !shift) {
            this._manager.clearSelection();
        }
    }

    _onPrimaryClickRelease() {
        if (!this._pressState)
            return;
        const state = this._pressState;
        this._pressState = null;

        if (state.doubleClickHandled)
            return;

        const [stageX, stageY] = global.get_pointer();
        const hitIcon = state.hitIcon;
        if (!hitIcon)
            return;

        const itemId = hitIcon.item.id;
        if (state.ctrl && !state.shift) {
            this._manager.toggleSelection(itemId);
        } else if (!state.ctrl && !state.shift && state.wasSelected) {
            // Clicked an already-selected icon without dragging: narrow multi-selection to this icon
            this._manager.selectOnly(itemId);
        }

        const singleClickOpen = this._manager.settings.get_boolean('single-click-open');
        if (singleClickOpen && !state.ctrl && !state.shift) {
            this._lastClickTime = 0;
            this._lastClickItemId = null;
            this._manager.openItems([hitIcon.item]);
            return;
        }

        this._lastClickTime = Date.now();
        this._lastClickItemId = itemId;
        this._lastClickX = stageX;
        this._lastClickY = stageY;
    }

    _onContextMenuRequest(stageX, stageY) {
        this._manager.focusDesktop(this);
        const hitIcon = this.getIconAtStageCoords(stageX, stageY);
        if (hitIcon) {
            if (!this._manager.isSelected(hitIcon.item.id))
                this._manager.selectOnly(hitIcon.item.id);
            this._manager.openIconContextMenu(stageX, stageY, hitIcon.item);
        } else {
            this._manager.openDesktopContextMenu(stageX, stageY, this.monitorIndex);
        }
    }

    _onPanBegin() {
        const begin = this._panGesture.get_begin_centroid_abs();
        const stageX = begin.x;
        const stageY = begin.y;
        const [, , mods] = global.get_pointer();
        const ctrl = Boolean(mods & Clutter.ModifierType.CONTROL_MASK);

        this._pressState = null;
        this._manager.closeContextMenu();
        this._manager.focusDesktop(this);

        const hitIcon = this.getIconAtStageCoords(stageX, stageY);
        if (hitIcon && this._iconsVisible) {
            // Start Icon Drag
            this._draggingIcons = true;
            if (!this._manager.isSelected(hitIcon.item.id))
                this._manager.selectOnly(hitIcon.item.id);
            this._manager.beginIconDrag(hitIcon, stageX, stageY);
        } else if (this._iconsVisible) {
            // Start Rubber-Band Lasso Selection
            this._rubberBandActive = true;
            this._rubberCtrlHeld = ctrl;
            this._rubberInitialSelection = new Set(this._manager.getSelectedIds());
            if (!ctrl)
                this._manager.clearSelection();

            const local = this.stageToLocal(stageX, stageY);
            this._rubberStartX = local.x;
            this._rubberStartY = local.y;
            this._rubberBand.set_position(local.x, local.y);
            this._rubberBand.set_size(1, 1);
            this._rubberBand.show();
        }
    }

    _onPanUpdate() {
        const current = this._panGesture.get_centroid_abs();
        if (this._draggingIcons) {
            this._manager.updateIconDrag(current.x, current.y);
            return;
        }
        if (this._rubberBandActive)
            this._updateRubberBand(current.x, current.y);
    }

    _onPanEnd() {
        const current = this._panGesture.get_centroid_abs();
        if (this._draggingIcons) {
            this._draggingIcons = false;
            const [, , mods] = global.get_pointer();
            const copyMode = Boolean(mods & Clutter.ModifierType.CONTROL_MASK);
            this._manager.endIconDrag(current.x, current.y, copyMode);
            return;
        }
        if (this._rubberBandActive) {
            this._updateRubberBand(current.x, current.y);
            this._endRubberBand();
        }
    }

    _onPanCancel() {
        if (this._draggingIcons) {
            this._draggingIcons = false;
            this._manager.cancelIconDrag();
        }
        if (this._rubberBandActive)
            this._endRubberBand();
    }

    _updateRubberBand(stageX, stageY) {
        const local = this.stageToLocal(stageX, stageY);
        const clampedX = Math.max(0, Math.min(this.workArea.width, local.x));
        const clampedY = Math.max(0, Math.min(this.workArea.height, local.y));

        const rect = {
            x: Math.min(this._rubberStartX, clampedX),
            y: Math.min(this._rubberStartY, clampedY),
            width: Math.max(1, Math.abs(clampedX - this._rubberStartX)),
            height: Math.max(1, Math.abs(clampedY - this._rubberStartY)),
        };

        this._rubberBand.set_position(rect.x, rect.y);
        this._rubberBand.set_size(rect.width, rect.height);

        const nextSelection = new Set(this._rubberCtrlHeld ? this._rubberInitialSelection : []);
        for (const [id, actor] of this._icons.entries()) {
            const actorRect = {
                x: actor.x,
                y: actor.y,
                width: actor.width,
                height: actor.height,
            };
            if (rectsIntersect(rect, actorRect)) {
                if (this._rubberCtrlHeld && this._rubberInitialSelection.has(id))
                    nextSelection.delete(id);
                else
                    nextSelection.add(id);
            }
        }
        this._manager.setSelection(nextSelection);
    }

    _endRubberBand() {
        this._rubberBandActive = false;
        this._rubberBand.hide();
        this._rubberInitialSelection.clear();
    }
});
