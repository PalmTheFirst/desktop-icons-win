// Shared constants, icon size presets, and formatting helpers.

export const EXTENSION_UUID = 'desktop-icons-win@gnome-extensions.org';
export const SCHEMA_ID = 'org.gnome.shell.extensions.desktop-icons-win';

export const ICON_SIZE_PRESETS = {
    small: 36,
    medium: 48,
    large: 72,
};

export const ITEM_KIND = {
    FILE: 'file',
    COMPUTER: 'computer',
    HOME: 'home',
    TRASH: 'trash',
    VOLUME: 'volume',
};

export const SORT_BY = {
    NAME: 'name',
    SIZE: 'size',
    TYPE: 'type',
    MODIFIED: 'modified',
};

export const SORT_ORDER = {
    ASCENDING: 'ascending',
    DESCENDING: 'descending',
};

export const START_CORNER = {
    TOP_LEFT: 'top-left',
    TOP_RIGHT: 'top-right',
    BOTTOM_LEFT: 'bottom-left',
    BOTTOM_RIGHT: 'bottom-right',
};

export const FILL_DIRECTION = {
    VERTICAL: 'vertical',
    HORIZONTAL: 'horizontal',
};

export const MULTI_MONITOR_MODE = {
    PRIMARY: 'primary',
    ALL: 'all',
};

export const ARCHIVE_EXTENSIONS = [
    '.tar.gz',
    '.tar.xz',
    '.tar.bz2',
    '.tar.zst',
    '.tgz',
    '.txz',
    '.tbz2',
    '.zip',
    '.tar',
    '.7z',
    '.rar',
];

export const IMAGE_MIME_PREFIXES = ['image/'];

export const DOUBLE_CLICK_TIMEOUT_MS = 400;
export const DOUBLE_CLICK_MAX_DISTANCE = 10;
export const DRAG_THRESHOLD_PX = 8;
export const GRID_MARGIN = 12;

export function getEffectiveIconSize(settings) {
    const preset = settings.get_string('icon-size-preset');
    if (preset === 'custom')
        return Math.max(24, Math.min(128, settings.get_int('custom-icon-size')));
    return ICON_SIZE_PRESETS[preset] ?? ICON_SIZE_PRESETS.medium;
}

export function getCellDimensions(settings) {
    const iconSize = getEffectiveIconSize(settings);
    const fontSize = settings.get_int('label-font-size');
    const maxLines = settings.get_int('label-max-lines');
    const spacing = settings.get_int('grid-spacing');

    const cellWidth = Math.max(96, Math.round(iconSize * 1.65 + 24));
    const lineHeight = Math.round(fontSize * 1.5);
    const cellHeight = Math.max(88, iconSize + 26 + lineHeight * maxLines);

    return {
        iconSize,
        fontSize,
        maxLines,
        spacing,
        cellWidth,
        cellHeight,
    };
}

export function isArchiveName(filename) {
    if (!filename)
        return false;
    const lower = filename.toLowerCase();
    return ARCHIVE_EXTENSIONS.some(ext => lower.endsWith(ext));
}

export function splitNameAndExtension(filename, isDirectory = false) {
    if (isDirectory || !filename)
        return {stem: filename || '', ext: ''};

    const lower = filename.toLowerCase();
    for (const compound of ['.tar.gz', '.tar.xz', '.tar.bz2', '.tar.zst']) {
        if (lower.endsWith(compound) && filename.length > compound.length) {
            return {
                stem: filename.slice(0, filename.length - compound.length),
                ext: filename.slice(filename.length - compound.length),
            };
        }
    }

    const dotIdx = filename.lastIndexOf('.');
    // Don't treat leading dot (dotfiles like .bashrc) as an extension
    if (dotIdx <= 0 || dotIdx === filename.length - 1)
        return {stem: filename, ext: ''};

    return {
        stem: filename.slice(0, dotIdx),
        ext: filename.slice(dotIdx),
    };
}

export function formatFileSize(bytes) {
    if (bytes === null || bytes === undefined || Number.isNaN(bytes))
        return '—';
    if (bytes < 1024)
        return `${bytes} B`;

    const units = ['KB', 'MB', 'GB', 'TB'];
    let value = bytes / 1024;
    let unitIndex = 0;
    while (value >= 1024 && unitIndex < units.length - 1) {
        value /= 1024;
        unitIndex++;
    }
    const decimals = value >= 100 ? 0 : value >= 10 ? 1 : 2;
    return `${value.toFixed(decimals)} ${units[unitIndex]}`;
}

export function formatDateTime(unixSeconds) {
    if (!unixSeconds || unixSeconds <= 0)
        return '—';
    try {
        const dt = new Date(unixSeconds * 1000);
        return dt.toLocaleString(undefined, {
            year: 'numeric',
            month: '2-digit',
            day: '2-digit',
            hour: '2-digit',
            minute: '2-digit',
        });
    } catch {
        return '—';
    }
}

export function formatPermissions(unixMode) {
    if (unixMode === null || unixMode === undefined)
        return '—';
    const perms = unixMode & 0o777;
    const triad = shift => {
        const bits = (perms >> shift) & 0o7;
        return `${bits & 4 ? 'r' : '-'}${bits & 2 ? 'w' : '-'}${bits & 1 ? 'x' : '-'}`;
    };
    const octal = perms.toString(8).padStart(3, '0');
    return `${triad(6)}${triad(3)}${triad(0)} (${octal})`;
}
