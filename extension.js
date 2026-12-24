// Desktop Icons (Windows Style) — GNOME Shell 51 Extension Entry Point
import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';

import {DesktopManager} from './lib/desktopManager.js';

export default class DesktopIconsWinExtension extends Extension {
    enable() {
        this._manager = new DesktopManager(this);
    }

    disable() {
        if (this._manager) {
            this._manager.destroy();
            this._manager = null;
        }
    }
}
