// Visual actor for a single desktop icon with thumbnail support, emblems, and tooltip.
import Clutter from 'gi://Clutter';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';
import Pango from 'gi://Pango';
import St from 'gi://St';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import {ITEM_KIND, formatFileSize} from './constants.js';
import {_, format} from './i18n.js';

const TOOLTIP_DELAY_MS = 650;

export const DesktopIcon = GObject.registerClass(
class DesktopIcon extends St.Widget {
    _init(item, settings, thumbnailer) {
        super._init({
            style_class: 'desktop-icon',
            reactive: true,
            track_hover: true,
            can_focus: false,
            layout_manager: new Clutter.BinLayout(),
        });

        this.item = item;
        this._settings = settings;
        this._thumbnailer = thumbnailer;
        this._selected = false;
        this._focused = false;
        this._cut = false;
        this._dropTarget = false;
        this._dragging = false;
        this._destroyed = false;
        this._gridCol = 0;
        this._gridRow = 0;
        this._monitorIndex = 0;

        this._tooltipTimerId = 0;
        this._tooltipActor = null;
        this._thumbRequestToken = 0;

        this._box = new St.BoxLayout({
            orientation: Clutter.Orientation.VERTICAL,
            style_class: 'desktop-icon-box',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
            y_expand: true,
        });
        this.add_child(this._box);

        this._iconStack = new St.Widget({
            style_class: 'desktop-icon-image-container',
            layout_manager: new Clutter.BinLayout(),
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._box.add_child(this._iconStack);

        this._iconBin = new St.Bin({
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
            x_expand: true,
            y_expand: true,
        });
        this._iconStack.add_child(this._iconBin);

        this._emblemContainer = new St.Bin({
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.END,
            x_expand: true,
            y_expand: true,
        });
        this._iconStack.add_child(this._emblemContainer);

        this._badgeContainer = new St.Bin({
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
            y_expand: true,
        });
        this._iconStack.add_child(this._badgeContainer);

        this._label = new St.Label({
            style_class: 'desktop-icon-label',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.START,
            x_expand: true,
        });
        const clutterText = this._label.get_clutter_text();
        clutterText.set_single_line_mode(false);
        clutterText.set_line_wrap(true);
        clutterText.set_line_wrap_mode(Pango.WrapMode.WORD_CHAR);
        clutterText.set_ellipsize(Pango.EllipsizeMode.END);
        clutterText.set_line_alignment(Pango.Alignment.CENTER);
        this._box.add_child(this._label);

        this.connect('notify::hover', () => this._onHoverChanged());
        this.connect('destroy', () => this._onDestroy());
    }

    get gridCol() {
        return this._gridCol;
    }

    get gridRow() {
        return this._gridRow;
    }

    get monitorIndex() {
        return this._monitorIndex;
    }

    setGridPosition(monitorIndex, col, row) {
        this._monitorIndex = monitorIndex;
        this._gridCol = col;
        this._gridRow = row;
    }

    updateItem(item, dims) {
        this.item = item;
        this.applyDimensions(dims);
    }

    applyDimensions(dims) {
        const {iconSize, fontSize, maxLines, cellWidth, cellHeight} = dims;
        const showExt = this._settings.get_boolean('show-file-extensions');
        const showEmblems = this._settings.get_boolean('show-emblems');
        const showThumbs = this._settings.get_boolean('show-thumbnails');

        this.set_size(cellWidth, cellHeight);

        const stackSize = iconSize + 6;
        this._iconStack.set_size(stackSize, stackSize);

        // Render default GIcon immediately
        this._setGIcon(iconSize);

        // Label styling & line clamping
        const labelText = this.item.getDisplayLabel(showExt);
        this._label.set_text(labelText);
        const lineHeightPx = Math.round(fontSize * 1.48);
        const maxLabelHeight = Math.max(lineHeightPx + 4, lineHeightPx * maxLines + 4);
        this._label.set_style(`font-size: ${fontSize}pt; max-height: ${maxLabelHeight}px;`);
        this._label.set_width(Math.max(40, cellWidth - 10));

        // Emblems (symlink, .desktop shortcut, untrusted launcher, executable)
        this._updateEmblem(showEmblems, iconSize);

        // Trash count pill badge
        this._updateTrashBadge();

        // Async thumbnail for images
        if (showThumbs && this.item.isThumbnailable && this._thumbnailer)
            this._loadThumbnailAsync(iconSize);
    }

    _setGIcon(iconSize) {
        const iconWidget = new St.Icon({
            gicon: this.item.gicon,
            icon_size: iconSize,
            fallback_icon_name: this.item.isDirectory ? 'folder' : 'text-x-generic',
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._iconBin.set_child(iconWidget);
    }

    async _loadThumbnailAsync(iconSize) {
        const token = ++this._thumbRequestToken;
        const thumb = await this._thumbnailer.loadThumbnail(this.item, iconSize);
        if (this._destroyed || token !== this._thumbRequestToken || !thumb)
            return;

        const thumbActor = new St.Widget({
            style_class: 'desktop-icon-thumbnail',
            content: thumb.content,
            width: thumb.width,
            height: thumb.height,
            x_align: Clutter.ActorAlign.CENTER,
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._iconBin.set_child(thumbActor);
    }

    _updateEmblem(showEmblems, iconSize) {
        this._emblemContainer.set_child(null);
        if (!showEmblems)
            return;

        const emblemPx = Math.max(10, Math.min(16, Math.round(iconSize * 0.28)));
        let iconName = null;
        let styleClass = 'desktop-icon-emblem';

        if (this.item.isDesktopFile && !this.item.isTrustedLauncher && !this.item.desktopUrl) {
            iconName = 'dialog-warning-symbolic';
            styleClass = 'desktop-icon-emblem-untrusted';
        } else if (this.item.isSymlink) {
            iconName = 'emblem-symbolic-link';
        } else if (this.item.isDesktopFile) {
            iconName = 'insert-link-symbolic';
        } else if (this.item.isExecutableFile) {
            iconName = 'utilities-terminal-symbolic';
        }

        if (iconName) {
            const emblem = new St.Icon({
                icon_name: iconName,
                icon_size: emblemPx,
                style_class: styleClass,
            });
            this._emblemContainer.set_child(emblem);
        }
    }

    _updateTrashBadge() {
        this._badgeContainer.set_child(null);
        if (this.item.kind === ITEM_KIND.TRASH && this.item.trashCount > 0) {
            const countStr = this.item.trashCount > 99 ? '99+' : String(this.item.trashCount);
            const badge = new St.Label({
                text: countStr,
                style_class: 'desktop-icon-trash-badge',
            });
            this._badgeContainer.set_child(badge);
        }
    }

    setSelected(selected) {
        this._selected = Boolean(selected);
        if (this._selected)
            this.add_style_class_name('selected');
        else
            this.remove_style_class_name('selected');
    }

    setFocused(focused) {
        this._focused = Boolean(focused);
        if (this._focused)
            this.add_style_class_name('focused');
        else
            this.remove_style_class_name('focused');
    }

    setCut(cut) {
        this._cut = Boolean(cut);
        if (this._cut)
            this.add_style_class_name('cut');
        else
            this.remove_style_class_name('cut');
    }

    setDropTarget(active) {
        this._dropTarget = Boolean(active);
        if (this._dropTarget)
            this.add_style_class_name('drop-target');
        else
            this.remove_style_class_name('drop-target');
    }

    setDragging(dragging) {
        this._dragging = Boolean(dragging);
        if (this._dragging) {
            this.add_style_class_name('dragging');
            this.hideTooltip();
        } else {
            this.remove_style_class_name('dragging');
        }
    }

    _buildTooltipText() {
        const lines = [this.item.rawDisplayName || this.item.fileName];
        if (this.item.kind === ITEM_KIND.TRASH) {
            lines.push(this.item.trashCount > 0
                ? format('%d items', this.item.trashCount)
                : _('Empty'));
        } else if (this.item.isSymlink && this.item.symlinkTarget) {
            lines.push(`→ ${this.item.symlinkTarget}`);
        } else if (this.item.isDesktopFile && !this.item.isTrustedLauncher && !this.item.desktopUrl) {
            lines.push(_('Untrusted launcher'));
        } else if (this.item.isRealFile && !this.item.isDirectory) {
            lines.push(formatFileSize(this.item.size));
        }
        return lines.join('\n');
    }

    _onHoverChanged() {
        if (this.hover && !this._dragging) {
            this._scheduleTooltip();
        } else {
            this.hideTooltip();
        }
    }

    _scheduleTooltip() {
        this._cancelTooltipTimer();
        this._tooltipTimerId = GLib.timeout_add(GLib.PRIORITY_DEFAULT, TOOLTIP_DELAY_MS, () => {
            this._tooltipTimerId = 0;
            if (!this._destroyed && this.hover && !this._dragging && this.visible)
                this._showTooltip();
            return GLib.SOURCE_REMOVE;
        });
    }

    _cancelTooltipTimer() {
        if (this._tooltipTimerId) {
            GLib.source_remove(this._tooltipTimerId);
            this._tooltipTimerId = 0;
        }
    }

    _showTooltip() {
        this.hideTooltip();
        const text = this._buildTooltipText();
        if (!text)
            return;

        this._tooltipActor = new St.Label({
            text,
            style_class: 'desktop-icon-tooltip',
            reactive: false,
        });
        Main.uiGroup.add_child(this._tooltipActor);

        const [stageX, stageY] = this.get_transformed_position();
        const [iconW, iconH] = this.get_size();
        const [, tipW] = this._tooltipActor.get_preferred_width(-1);
        const [, tipH] = this._tooltipActor.get_preferred_height(-1);

        let x = Math.round(stageX + (iconW - tipW) / 2);
        let y = Math.round(stageY + iconH + 4);

        const monitor = Main.layoutManager.monitors[this._monitorIndex] || Main.layoutManager.primaryMonitor;
        if (monitor) {
            x = Math.max(monitor.x + 6, Math.min(monitor.x + monitor.width - tipW - 6, x));
            if (y + tipH > monitor.y + monitor.height - 6)
                y = Math.round(stageY - tipH - 6);
        }

        this._tooltipActor.set_position(x, y);
    }

    hideTooltip() {
        this._cancelTooltipTimer();
        if (this._tooltipActor) {
            this._tooltipActor.destroy();
            this._tooltipActor = null;
        }
    }

    _onDestroy() {
        this._destroyed = true;
        this._thumbRequestToken++;
        this.hideTooltip();
    }
});
