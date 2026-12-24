// Data model representing files, folders, .desktop launchers, and system icons on the Desktop.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {
    ITEM_KIND,
    SORT_BY,
    SORT_ORDER,
    IMAGE_MIME_PREFIXES,
    isArchiveName,
    splitNameAndExtension,
} from './constants.js';
import {_, format} from './i18n.js';
import {resolveGIcon} from './iconResolver.js';

export const FILE_QUERY_ATTRIBUTES = [
    Gio.FILE_ATTRIBUTE_STANDARD_NAME,
    Gio.FILE_ATTRIBUTE_STANDARD_DISPLAY_NAME,
    Gio.FILE_ATTRIBUTE_STANDARD_TYPE,
    Gio.FILE_ATTRIBUTE_STANDARD_ICON,
    Gio.FILE_ATTRIBUTE_STANDARD_CONTENT_TYPE,
    Gio.FILE_ATTRIBUTE_STANDARD_SIZE,
    Gio.FILE_ATTRIBUTE_STANDARD_IS_HIDDEN,
    Gio.FILE_ATTRIBUTE_STANDARD_IS_BACKUP,
    Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK,
    Gio.FILE_ATTRIBUTE_STANDARD_SYMLINK_TARGET,
    Gio.FILE_ATTRIBUTE_TIME_MODIFIED,
    Gio.FILE_ATTRIBUTE_TIME_ACCESS,
    Gio.FILE_ATTRIBUTE_UNIX_MODE,
    Gio.FILE_ATTRIBUTE_ACCESS_CAN_EXECUTE,
    Gio.FILE_ATTRIBUTE_ACCESS_CAN_WRITE,
    'metadata::trusted',
].join(',');

export class DesktopItem {
    constructor(props) {
        this.id = props.id;
        this.kind = props.kind ?? ITEM_KIND.FILE;
        this.file = props.file ?? null;
        this.uri = props.uri ?? (this.file ? this.file.get_uri() : '');
        this.path = props.path ?? (this.file ? this.file.get_path() : null);

        this.fileName = props.fileName ?? '';
        this.rawDisplayName = props.rawDisplayName ?? this.fileName;
        this.contentType = props.contentType ?? 'application/octet-stream';
        this.fileType = props.fileType ?? Gio.FileType.REGULAR;
        this.size = props.size ?? 0;
        this.modifiedTime = props.modifiedTime ?? 0;
        this.accessTime = props.accessTime ?? 0;
        this.unixMode = props.unixMode ?? null;

        this.isHidden = Boolean(props.isHidden);
        this.isSymlink = Boolean(props.isSymlink);
        this.symlinkTarget = props.symlinkTarget ?? null;
        this.canExecute = Boolean(props.canExecute);
        this.canWrite = props.canWrite !== undefined ? Boolean(props.canWrite) : true;

        this.gicon = props.gicon ?? null;
        this.desktopAppInfo = props.desktopAppInfo ?? null;
        this.desktopUrl = props.desktopUrl ?? null;
        this.isDesktopFile = Boolean(props.isDesktopFile);
        this.isTrustedLauncher = Boolean(props.isTrustedLauncher);

        // System-specific fields
        this.mount = props.mount ?? null;
        this.trashCount = props.trashCount ?? 0;
        this.systemSortRank = props.systemSortRank ?? 100;
    }

    get isRealFile() {
        return this.kind === ITEM_KIND.FILE;
    }

    get isSystemItem() {
        return this.kind !== ITEM_KIND.FILE;
    }

    get isDirectory() {
        if (this.kind === ITEM_KIND.COMPUTER || this.kind === ITEM_KIND.HOME || this.kind === ITEM_KIND.TRASH || this.kind === ITEM_KIND.VOLUME)
            return true;
        return this.fileType === Gio.FileType.DIRECTORY;
    }

    get isExecutableFile() {
        return this.isRealFile && !this.isDirectory && !this.isDesktopFile && this.canExecute;
    }

    get isArchive() {
        return this.isRealFile && !this.isDirectory && isArchiveName(this.fileName);
    }

    get isThumbnailable() {
        if (!this.isRealFile || this.isDirectory || !this.path)
            return false;
        if (!this.contentType)
            return false;
        return IMAGE_MIME_PREFIXES.some(prefix => this.contentType.startsWith(prefix));
    }

    get canDropFilesInto() {
        if (this.kind === ITEM_KIND.TRASH || this.kind === ITEM_KIND.HOME)
            return true;
        if (this.kind === ITEM_KIND.VOLUME)
            return Boolean(this.file);
        if (this.isDirectory && this.canWrite)
            return true;
        if (this.isDesktopFile && this.isTrustedLauncher && this.desktopAppInfo)
            return true;
        return false;
    }

    getDisplayLabel(showFileExtensions = true) {
        if (this.kind === ITEM_KIND.COMPUTER)
            return _('This PC');
        if (this.kind === ITEM_KIND.TRASH) {
            if (this.trashCount > 0)
                return format('Trash (%d)', this.trashCount);
            return _('Trash');
        }
        if (this.kind === ITEM_KIND.HOME)
            return _('Home');
        if (this.kind === ITEM_KIND.VOLUME)
            return this.rawDisplayName;

        if (this.isDesktopFile) {
            if (this.isTrustedLauncher && this.desktopAppInfo) {
                const name = this.desktopAppInfo.get_display_name() || this.desktopAppInfo.get_name();
                if (name)
                    return name;
            }
            if (this.desktopUrl && this.rawDisplayName)
                return this.rawDisplayName;
            // Strip .desktop suffix when trusted
            if (this.isTrustedLauncher && this.fileName.endsWith('.desktop'))
                return this.fileName.slice(0, -8);
        }

        if (!showFileExtensions && !this.isDirectory) {
            const {stem} = splitNameAndExtension(this.rawDisplayName, false);
            return stem || this.rawDisplayName;
        }
        return this.rawDisplayName;
    }

    static fromFileInfo(file, info) {
        const fileName = info.get_name();
        const rawDisplayName = info.get_display_name() || fileName;
        const path = file.get_path();
        const uri = file.get_uri();
        const fileType = info.get_file_type();
        const contentType = info.get_content_type() || 'application/octet-stream';
        const size = info.get_size();
        const modifiedTime = info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_TIME_MODIFIED);
        const accessTime = info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_TIME_ACCESS);
        const unixMode = info.has_attribute(Gio.FILE_ATTRIBUTE_UNIX_MODE)
            ? info.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE)
            : null;
        const isHidden = info.get_is_hidden() || info.get_is_backup() || fileName.startsWith('.');
        const isSymlink = info.get_is_symlink();
        const symlinkTarget = isSymlink ? info.get_symlink_target() : null;
        const canExecute = info.get_attribute_boolean(Gio.FILE_ATTRIBUTE_ACCESS_CAN_EXECUTE);
        const canWrite = info.has_attribute(Gio.FILE_ATTRIBUTE_ACCESS_CAN_WRITE)
            ? info.get_attribute_boolean(Gio.FILE_ATTRIBUTE_ACCESS_CAN_WRITE)
            : true;

        let gicon = info.get_icon();
        let isDesktopFile = false;
        let desktopAppInfo = null;
        let desktopUrl = null;
        let isTrustedLauncher = false;
        let effectiveDisplayName = rawDisplayName;

        const looksLikeDesktop = fileType === Gio.FileType.REGULAR &&
            (fileName.endsWith('.desktop') || contentType === 'application/x-desktop');

        if (looksLikeDesktop && path) {
            isDesktopFile = true;
            const metadataTrusted = info.has_attribute('metadata::trusted') &&
                (info.get_attribute_string('metadata::trusted') === 'true' ||
                 info.get_attribute_string('metadata::trusted') === 'yes');
            const hasExecBit = unixMode !== null ? Boolean(unixMode & 0o111) : canExecute;
            isTrustedLauncher = metadataTrusted || hasExecBit;

            try {
                const keyFile = new GLib.KeyFile();
                keyFile.load_from_file(path, GLib.KeyFileFlags.NONE);
                const getKeyStr = key => {
                    try {
                        return keyFile.get_string('Desktop Entry', key);
                    } catch {
                        return null;
                    }
                };
                const getLocaleStr = key => {
                    try {
                        return keyFile.get_locale_string('Desktop Entry', key, null);
                    } catch {
                        return getKeyStr(key);
                    }
                };

                const entryType = getKeyStr('Type') || 'Application';
                const rawUrl = getKeyStr('URL');
                const rawIconKey = getKeyStr('Icon');

                if (entryType === 'Link' && rawUrl) {
                    desktopUrl = rawUrl;
                    isTrustedLauncher = true; // Web links open via browser safely
                    const linkName = getLocaleStr('Name');
                    if (linkName)
                        effectiveDisplayName = linkName;
                    if (rawIconKey)
                        gicon = resolveGIcon(rawIconKey);
                    else
                        gicon = new Gio.ThemedIcon({name: 'web-browser'});
                } else {
                    desktopAppInfo = GioUnix.DesktopAppInfo.new_from_filename(path);
                    if (desktopAppInfo) {
                        const appIcon = desktopAppInfo.get_icon();
                        if (rawIconKey)
                            gicon = resolveGIcon(rawIconKey) || resolveGIcon(appIcon);
                        else if (appIcon)
                            gicon = resolveGIcon(appIcon);
                        const appName = desktopAppInfo.get_display_name() || desktopAppInfo.get_name();
                        if (appName && isTrustedLauncher)
                            effectiveDisplayName = appName;
                    } else if (rawIconKey) {
                        gicon = resolveGIcon(rawIconKey);
                    }
                }
            } catch (e) {
                console.warn(`[desktop-icons-win] Failed to parse desktop file ${fileName}: ${e.message}`);
            }
        }

        return new DesktopItem({
            id: `file:${fileName}`,
            kind: ITEM_KIND.FILE,
            file,
            uri,
            path,
            fileName,
            rawDisplayName: effectiveDisplayName,
            contentType,
            fileType,
            size,
            modifiedTime,
            accessTime,
            unixMode,
            isHidden,
            isSymlink,
            symlinkTarget,
            canExecute,
            canWrite,
            gicon,
            desktopAppInfo,
            desktopUrl,
            isDesktopFile,
            isTrustedLauncher,
            systemSortRank: 100,
        });
    }

    static createComputerItem() {
        return new DesktopItem({
            id: 'system:computer',
            kind: ITEM_KIND.COMPUTER,
            file: null,
            uri: 'other-locations:///',
            path: '/',
            fileName: 'This PC',
            rawDisplayName: _('This PC'),
            contentType: 'inode/directory',
            fileType: Gio.FileType.DIRECTORY,
            gicon: new Gio.ThemedIcon({name: 'computer'}),
            systemSortRank: 0,
        });
    }

    static createHomeItem() {
        const homePath = GLib.get_home_dir();
        const file = Gio.File.new_for_path(homePath);
        return new DesktopItem({
            id: 'system:home',
            kind: ITEM_KIND.HOME,
            file,
            uri: file.get_uri(),
            path: homePath,
            fileName: 'Home',
            rawDisplayName: _('Home'),
            contentType: 'inode/directory',
            fileType: Gio.FileType.DIRECTORY,
            gicon: new Gio.ThemedIcon({name: 'user-home'}),
            systemSortRank: 1,
        });
    }

    static createTrashItem(trashCount = 0) {
        const file = Gio.File.new_for_uri('trash:///');
        const iconName = trashCount > 0 ? 'user-trash-full' : 'user-trash';
        return new DesktopItem({
            id: 'system:trash',
            kind: ITEM_KIND.TRASH,
            file,
            uri: 'trash:///',
            path: null,
            fileName: 'Trash',
            rawDisplayName: _('Trash'),
            contentType: 'inode/directory',
            fileType: Gio.FileType.DIRECTORY,
            gicon: new Gio.ThemedIcon({name: iconName}),
            trashCount,
            systemSortRank: 2,
        });
    }

    static createVolumeItem(mount) {
        const root = mount.get_root();
        const uri = root ? root.get_uri() : '';
        const path = root ? root.get_path() : null;
        const name = mount.get_name() || _('Mounted Drive');
        const icon = mount.get_icon() || new Gio.ThemedIcon({name: 'drive-removable-media'});
        return new DesktopItem({
            id: `volume:${uri || name}`,
            kind: ITEM_KIND.VOLUME,
            file: root,
            uri,
            path,
            fileName: name,
            rawDisplayName: name,
            contentType: 'inode/directory',
            fileType: Gio.FileType.DIRECTORY,
            gicon: icon,
            mount,
            systemSortRank: 3,
        });
    }
}

export function sortDesktopItems(items, options = {}) {
    const {
        sortBy = SORT_BY.NAME,
        sortOrder = SORT_ORDER.ASCENDING,
        foldersFirst = true,
        showFileExtensions = true,
    } = options;

    const dir = sortOrder === SORT_ORDER.DESCENDING ? -1 : 1;
    const collator = new Intl.Collator(undefined, {numeric: true, sensitivity: 'base'});

    return [...items].sort((a, b) => {
        // System icons always sit first in deterministic order (Home, Trash, Drives)
        if (a.isSystemItem || b.isSystemItem) {
            if (a.systemSortRank !== b.systemSortRank)
                return a.systemSortRank - b.systemSortRank;
            if (a.isSystemItem && b.isSystemItem)
                return collator.compare(a.rawDisplayName, b.rawDisplayName);
        }

        if (foldersFirst && a.isDirectory !== b.isDirectory)
            return a.isDirectory ? -1 : 1;

        let cmp = 0;
        switch (sortBy) {
        case SORT_BY.SIZE:
            cmp = (a.size || 0) - (b.size || 0);
            break;
        case SORT_BY.TYPE: {
            const typeA = a.isDirectory ? '0:folder' : (a.contentType || '');
            const typeB = b.isDirectory ? '0:folder' : (b.contentType || '');
            cmp = collator.compare(typeA, typeB);
            break;
        }
        case SORT_BY.MODIFIED:
            cmp = (a.modifiedTime || 0) - (b.modifiedTime || 0);
            break;
        case SORT_BY.NAME:
        default:
            cmp = collator.compare(
                a.getDisplayLabel(showFileExtensions),
                b.getDisplayLabel(showFileExtensions)
            );
            break;
        }

        if (cmp === 0) {
            cmp = collator.compare(
                a.getDisplayLabel(showFileExtensions),
                b.getDisplayLabel(showFileExtensions)
            );
        }
        return cmp * dir;
    });
}
