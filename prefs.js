// Native GTK4 + Libadwaita Preferences window for Desktop Icons (Windows Style).
import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {_} from './lib/i18n.js';

function createEnumComboRow(title, subtitle, items, settings, key) {
    const labels = items.map(item => item.label);
    const values = items.map(item => item.value);

    const row = new Adw.ComboRow({
        title,
        subtitle: subtitle || '',
        model: Gtk.StringList.new(labels),
    });

    const syncFromSettings = () => {
        const current = settings.get_string(key);
        const idx = Math.max(0, values.indexOf(current));
        if (row.selected !== idx)
            row.selected = idx;
    };
    syncFromSettings();

    row.connect('notify::selected', () => {
        const val = values[row.selected];
        if (val && settings.get_string(key) !== val)
            settings.set_string(key, val);
    });
    settings.connect(`changed::${key}`, syncFromSettings);

    return row;
}

function createSwitchRow(title, subtitle, settings, key) {
    const row = new Adw.SwitchRow({
        title,
        subtitle: subtitle || '',
    });
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function createSpinRow(title, subtitle, min, max, step, settings, key) {
    const row = new Adw.SpinRow({
        title,
        subtitle: subtitle || '',
        adjustment: new Gtk.Adjustment({
            lower: min,
            upper: max,
            step_increment: step,
            page_increment: step * 2,
            value: settings.get_int(key),
        }),
    });
    settings.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

export default class DesktopIconsWinPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window.set_default_size(640, 720);

        // ============================================================
        // Page 1: Appearance
        // ============================================================
        const appearancePage = new Adw.PreferencesPage({
            title: _('Appearance'),
            icon_name: 'applications-graphics-symbolic',
        });

        const iconGroup = new Adw.PreferencesGroup({
            title: _('Icons & Labels'),
        });

        const sizePresetRow = createEnumComboRow(
            _('Icon Size'),
            '',
            [
                {value: 'small', label: _('Small')},
                {value: 'medium', label: _('Medium')},
                {value: 'large', label: _('Large')},
                {value: 'custom', label: _('Custom')},
            ],
            settings,
            'icon-size-preset'
        );
        iconGroup.add(sizePresetRow);

        const customSizeRow = createSpinRow(
            _('Custom Icon Size (px)'),
            '',
            24, 128, 4,
            settings,
            'custom-icon-size'
        );
        const updateCustomSensitive = () => {
            customSizeRow.sensitive = settings.get_string('icon-size-preset') === 'custom';
        };
        updateCustomSensitive();
        settings.connect('changed::icon-size-preset', updateCustomSensitive);
        iconGroup.add(customSizeRow);

        iconGroup.add(createSpinRow(_('Label Font Size (pt)'), '', 9, 20, 1, settings, 'label-font-size'));
        iconGroup.add(createSpinRow(_('Maximum Label Lines'), '', 1, 4, 1, settings, 'label-max-lines'));
        iconGroup.add(createSpinRow(_('Grid Spacing (px)'), '', 4, 40, 2, settings, 'grid-spacing'));
        appearancePage.add(iconGroup);

        const displayGroup = new Adw.PreferencesGroup({
            title: _('Display Options'),
        });
        displayGroup.add(createSwitchRow(_('Show Desktop Icons'), '', settings, 'show-desktop-icons'));
        displayGroup.add(createSwitchRow(_('Show Image Thumbnails'), '', settings, 'show-thumbnails'));
        displayGroup.add(createSwitchRow(_('Show File Extensions'), '', settings, 'show-file-extensions'));
        displayGroup.add(createSwitchRow(_('Show Hidden Files'), '', settings, 'show-hidden-files'));
        displayGroup.add(createSwitchRow(_('Show Shortcut & Link Emblems'), '', settings, 'show-emblems'));
        appearancePage.add(displayGroup);

        window.add(appearancePage);

        // ============================================================
        // Page 2: Layout & Monitors
        // ============================================================
        const layoutPage = new Adw.PreferencesPage({
            title: _('Layout & Monitors'),
            icon_name: 'view-grid-symbolic',
        });

        const arrangeGroup = new Adw.PreferencesGroup({
            title: _('Arrangement & Sorting'),
        });
        arrangeGroup.add(createSwitchRow(
            _('Auto Arrange Icons'),
            _('Automatically pack icons without gaps according to the sort order'),
            settings,
            'auto-arrange'
        ));
        arrangeGroup.add(createSwitchRow(
            _('Align Icons to Grid'),
            _('Snap icons cleanly to grid cells when dragging'),
            settings,
            'align-to-grid'
        ));
        arrangeGroup.add(createEnumComboRow(
            _('Sort By'),
            '',
            [
                {value: 'name', label: _('Name')},
                {value: 'size', label: _('Size')},
                {value: 'type', label: _('Item type')},
                {value: 'modified', label: _('Date modified')},
            ],
            settings,
            'sort-by'
        ));
        arrangeGroup.add(createEnumComboRow(
            _('Sort Direction'),
            '',
            [
                {value: 'ascending', label: _('Ascending')},
                {value: 'descending', label: _('Descending')},
            ],
            settings,
            'sort-order'
        ));
        arrangeGroup.add(createSwitchRow(_('Keep Folders First'), '', settings, 'folders-first'));
        layoutPage.add(arrangeGroup);

        const gridGroup = new Adw.PreferencesGroup({
            title: _('Grid & Multi-Monitor'),
        });
        gridGroup.add(createEnumComboRow(
            _('Start Corner'),
            '',
            [
                {value: 'top-left', label: _('Top Left')},
                {value: 'top-right', label: _('Top Right')},
                {value: 'bottom-left', label: _('Bottom Left')},
                {value: 'bottom-right', label: _('Bottom Right')},
            ],
            settings,
            'start-corner'
        ));
        gridGroup.add(createEnumComboRow(
            _('Fill Direction'),
            '',
            [
                {value: 'vertical', label: _('Vertical (Columns)')},
                {value: 'horizontal', label: _('Horizontal (Rows)')},
            ],
            settings,
            'fill-direction'
        ));
        gridGroup.add(createEnumComboRow(
            _('Monitors'),
            '',
            [
                {value: 'primary', label: _('Primary Monitor Only')},
                {value: 'all', label: _('All Monitors')},
            ],
            settings,
            'multi-monitor-mode'
        ));
        layoutPage.add(gridGroup);

        window.add(layoutPage);

        // ============================================================
        // Page 3: System & Behavior
        // ============================================================
        const systemPage = new Adw.PreferencesPage({
            title: _('System & Behavior'),
            icon_name: 'preferences-system-symbolic',
        });

        const systemIconsGroup = new Adw.PreferencesGroup({
            title: _('System Icons'),
        });
        systemIconsGroup.add(createSwitchRow(_('Show This PC'), '', settings, 'show-computer'));
        systemIconsGroup.add(createSwitchRow(_('Show Home Folder'), '', settings, 'show-home'));
        systemIconsGroup.add(createSwitchRow(_('Show Trash'), '', settings, 'show-trash'));
        systemIconsGroup.add(createSwitchRow(_('Show Mounted Drives'), '', settings, 'show-volumes'));
        systemPage.add(systemIconsGroup);

        const behaviorGroup = new Adw.PreferencesGroup({
            title: _('Interaction & Safety'),
        });
        behaviorGroup.add(createSwitchRow(
            _('Single-Click to Open'),
            _('Open files and folders on single click instead of double click'),
            settings,
            'single-click-open'
        ));
        behaviorGroup.add(createSwitchRow(_('Confirm Permanent Deletion'), '', settings, 'confirm-delete'));
        behaviorGroup.add(createSwitchRow(_('Confirm Emptying Trash'), '', settings, 'confirm-empty-trash'));

        const terminalRow = new Adw.EntryRow({
            title: _('Custom Terminal Command'),
        });
        settings.bind('terminal-command', terminalRow, 'text', Gio.SettingsBindFlags.DEFAULT);
        behaviorGroup.add(terminalRow);

        const terminalHint = new Adw.ActionRow({
            subtitle: _('Leave empty to auto-detect (Ptyxis, GNOME Console, GNOME Terminal, etc.)'),
        });
        behaviorGroup.add(terminalHint);
        systemPage.add(behaviorGroup);

        const shortcutsGroup = new Adw.PreferencesGroup({
            title: _('Keyboard Shortcuts'),
        });
        shortcutsGroup.add(new Adw.ActionRow({
            title: _('Desktop Icons'),
            subtitle: _(
                'F2: Rename · Del: Move to Trash · Shift+Del: Delete Permanently · ' +
                'Ctrl+C/X/V: Copy/Cut/Paste · Ctrl+A: Select All · Ctrl+Shift+N: New Folder · ' +
                'F5: Refresh · Alt+Enter: Properties'
            ),
            subtitle_selectable: true,
            subtitle_lines: 0,
        }));
        systemPage.add(shortcutsGroup);

        window.add(systemPage);
    }
}
