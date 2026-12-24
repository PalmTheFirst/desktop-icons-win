// Robust icon resolver for .desktop files, Steam icons, Flatpak exports, and user icon folders.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const ICON_SIZES_PREFERRED = [
    'scalable',
    '256x256',
    '512x512',
    '192x192',
    '128x128',
    '96x96',
    '64x64',
    '48x48',
    '32x32',
    '24x24',
    '16x16',
];

const ICON_CATEGORIES = ['apps', 'places', 'devices', 'mimetypes', 'categories'];
const ICON_EXTENSIONS = ['.svg', '.png', '.webp', '.xpm', '.ico'];

const _iconPathCache = new Map(); // iconName -> string | null

function buildSearchRoots() {
    const home = GLib.get_home_dir();
    return [
        GLib.build_filenamev([home, '.local', 'share', 'icons', 'hicolor']),
        GLib.build_filenamev([home, '.local', 'share', 'flatpak', 'exports', 'share', 'icons', 'hicolor']),
        '/var/lib/flatpak/exports/share/icons/hicolor',
        '/usr/share/icons/hicolor',
    ];
}

function buildFlatIconDirs() {
    const home = GLib.get_home_dir();
    return [
        GLib.build_filenamev([home, '.local', 'share', 'icons']),
        GLib.build_filenamev([home, '.icons']),
        GLib.build_filenamev([home, '.local', 'share', 'pixmaps']),
        '/usr/share/pixmaps',
    ];
}

function fileExists(path) {
    return GLib.file_test(path, GLib.FileTest.IS_REGULAR);
}

/**
 * Searches standard user, Steam, Flatpak, and system hicolor/pixmaps directories
 * for an icon file matching `iconName` (or returns it directly if it's already a path).
 */
export function findIconFileOnDisk(iconName, extraRoots = null) {
    if (!iconName || typeof iconName !== 'string')
        return null;

    const trimmed = iconName.trim();
    if (!trimmed)
        return null;

    // Direct path (absolute or ~/...)
    if (trimmed.startsWith('/') || trimmed.startsWith('~/')) {
        const expanded = trimmed.startsWith('~/')
            ? GLib.build_filenamev([GLib.get_home_dir(), trimmed.slice(2)])
            : trimmed;
        return fileExists(expanded) ? expanded : null;
    }

    if (!extraRoots && _iconPathCache.has(trimmed))
        return _iconPathCache.get(trimmed);

    const hasKnownExt = ICON_EXTENSIONS.some(ext => trimmed.toLowerCase().endsWith(ext));
    const candidateNames = hasKnownExt
        ? [trimmed]
        : ICON_EXTENSIONS.map(ext => `${trimmed}${ext}`);

    // 1. Check user & Flatpak & system hicolor trees (highest resolution first)
    const roots = extraRoots ? [...extraRoots, ...buildSearchRoots()] : buildSearchRoots();
    for (const root of roots) {
        if (!GLib.file_test(root, GLib.FileTest.IS_DIR))
            continue;
        for (const sizeDir of ICON_SIZES_PREFERRED) {
            const sizePath = GLib.build_filenamev([root, sizeDir]);
            if (!GLib.file_test(sizePath, GLib.FileTest.IS_DIR))
                continue;
            for (const cat of ICON_CATEGORIES) {
                for (const name of candidateNames) {
                    const full = GLib.build_filenamev([sizePath, cat, name]);
                    if (fileExists(full)) {
                        if (!extraRoots)
                            _iconPathCache.set(trimmed, full);
                        return full;
                    }
                }
            }
        }
    }

    // 2. Check flat icon/pixmap folders
    const flatDirs = buildFlatIconDirs();
    for (const dir of flatDirs) {
        if (!GLib.file_test(dir, GLib.FileTest.IS_DIR))
            continue;
        for (const name of candidateNames) {
            const full = GLib.build_filenamev([dir, name]);
            if (fileExists(full)) {
                if (!extraRoots)
                    _iconPathCache.set(trimmed, full);
                return full;
            }
        }
    }

    if (!extraRoots)
        _iconPathCache.set(trimmed, null);
    return null;
}

/**
 * Resolves a `.desktop` Icon= value or Gio.Icon into the best Gio.Icon,
 * preferring a direct Gio.FileIcon for icons found in user/Steam/Flatpak/hicolor paths
 * so stale `icon-theme.cache` files never cause missing icons.
 */
export function resolveGIcon(iconNameOrGIcon) {
    if (!iconNameOrGIcon)
        return null;

    if (typeof iconNameOrGIcon === 'string') {
        const diskPath = findIconFileOnDisk(iconNameOrGIcon);
        if (diskPath)
            return new Gio.FileIcon({file: Gio.File.new_for_path(diskPath)});
        try {
            return Gio.Icon.new_for_string(iconNameOrGIcon);
        } catch {
            return new Gio.ThemedIcon({name: iconNameOrGIcon});
        }
    }

    // If it's a Gio.ThemedIcon, check if any of its names resolves directly in user/Steam/Flatpak hicolor
    if (iconNameOrGIcon instanceof Gio.ThemedIcon) {
        const names = iconNameOrGIcon.get_names() || [];
        const home = GLib.get_home_dir();
        for (const name of names) {
            const diskPath = findIconFileOnDisk(name);
            // Prefer direct FileIcon when icon lives in user/flatpak/pixmaps or is a steam/custom app icon
            if (diskPath && (
                diskPath.startsWith(home) ||
                diskPath.includes('flatpak') ||
                diskPath.startsWith('/usr/share/pixmaps') ||
                name.startsWith('steam_icon_')
            )) {
                return new Gio.FileIcon({file: Gio.File.new_for_path(diskPath)});
            }
        }
    }

    return iconNameOrGIcon;
}

export function clearIconResolverCache() {
    _iconPathCache.clear();
}
