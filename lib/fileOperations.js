// Async file operations, clipboard integration (Nautilus-compatible), archives, and launchers.
import Gio from 'gi://Gio';
import GioUnix from 'gi://GioUnix';
import GLib from 'gi://GLib';

import {ITEM_KIND, splitNameAndExtension} from './constants.js';
import {_, format} from './i18n.js';

const MIME_GNOME_COPIED = 'x-special/gnome-copied-files';
const MIME_URI_LIST = 'text/uri-list';

// Internal fallback mirror so Cut dimming and immediate Paste work cleanly even across toolkits.
let _internalClipboard = {
    action: null, // 'copy' | 'cut'
    uris: [],
};

// --- Clean local promise wrappers (never mutate global Gio.File.prototype) ---

function queryInfoAsync(file, attrs, flags, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.query_info_async(attrs, flags, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.query_info_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function enumerateChildrenAsync(dir, attrs, flags, cancellable = null) {
    return new Promise((resolve, reject) => {
        dir.enumerate_children_async(attrs, flags, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.enumerate_children_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function nextFilesAsync(enumerator, numFiles = 100, cancellable = null) {
    return new Promise((resolve, reject) => {
        enumerator.next_files_async(numFiles, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.next_files_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function closeEnumeratorAsync(enumerator) {
    return new Promise(resolve => {
        enumerator.close_async(GLib.PRIORITY_DEFAULT, null, (obj, res) => {
            try {
                obj.close_finish(res);
            } catch {
                // Ignore close error
            }
            resolve();
        });
    });
}

function copyFileAsync(src, dest, flags, cancellable = null) {
    return new Promise((resolve, reject) => {
        src.copy_async(dest, flags, GLib.PRIORITY_DEFAULT, cancellable, null, (obj, res) => {
            try {
                resolve(obj.copy_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function moveFileAsync(src, dest, flags, cancellable = null) {
    return new Promise((resolve, reject) => {
        src.move_async(dest, flags, GLib.PRIORITY_DEFAULT, cancellable, null, (obj, res) => {
            try {
                resolve(obj.move_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function trashFileAsync(file, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.trash_async(GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.trash_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function deleteFileAsync(file, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.delete_async(GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.delete_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function makeDirectoryAsync(file, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.make_directory_async(GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.make_directory_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function setDisplayNameAsync(file, newName, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.set_display_name_async(newName, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.set_display_name_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function replaceContentsAsync(file, bytes, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.replace_contents_bytes_async(
            bytes,
            null,
            false,
            Gio.FileCreateFlags.REPLACE_DESTINATION,
            cancellable,
            (obj, res) => {
                try {
                    resolve(obj.replace_contents_finish(res));
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

function setAttributesAsync(file, info, flags, cancellable = null) {
    return new Promise((resolve, reject) => {
        file.set_attributes_async(info, flags, GLib.PRIORITY_DEFAULT, cancellable, (obj, res) => {
            try {
                resolve(obj.set_attributes_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function runSubprocessAsync(argv, cwd = null, cancellable = null) {
    return new Promise((resolve, reject) => {
        try {
            const launcher = new Gio.SubprocessLauncher({
                flags: Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE,
            });
            if (cwd)
                launcher.set_cwd(cwd);
            const proc = launcher.spawnv(argv);
            proc.communicate_utf8_async(null, cancellable, (obj, res) => {
                try {
                    const [, stdout, stderr] = obj.communicate_utf8_finish(res);
                    if (obj.get_successful())
                        resolve({stdout, stderr});
                    else
                        reject(new Error((stderr || stdout || `Command failed (${obj.get_exit_status()})`).trim()));
                } catch (e) {
                    reject(e);
                }
            });
        } catch (e) {
            reject(e);
        }
    });
}

// --- Pure helpers (also unit-testable outside Shell) ---

export function getDesktopDirPath() {
    const dir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_DESKTOP);
    if (dir && dir.length > 0)
        return dir;
    return GLib.build_filenamev([GLib.get_home_dir(), 'Desktop']);
}

export function getDesktopDirFile() {
    return Gio.File.new_for_path(getDesktopDirPath());
}

export function resolveUniqueChildFile(parentDirFile, desiredName, isDirectory = false) {
    let candidate = parentDirFile.get_child(desiredName);
    if (!candidate.query_exists(null))
        return candidate;

    const {stem, ext} = splitNameAndExtension(desiredName, isDirectory);
    const copyWord = _('copy');
    let counter = 1;
    while (counter < 10000) {
        const suffix = counter === 1 ? ` (${copyWord})` : ` (${copyWord} ${counter})`;
        candidate = parentDirFile.get_child(`${stem}${suffix}${ext}`);
        if (!candidate.query_exists(null))
            return candidate;
        counter++;
    }
    return parentDirFile.get_child(`${stem}-${Date.now()}${ext}`);
}

export function parseGnomeCopiedFiles(text) {
    if (!text || typeof text !== 'string')
        return null;
    const lines = text.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
    if (lines.length < 2)
        return null;
    const action = lines[0].toLowerCase();
    if (action !== 'copy' && action !== 'cut')
        return null;
    const uris = lines.slice(1).filter(line => line.includes('://'));
    if (uris.length === 0)
        return null;
    return {action, uris};
}

export function parseUriList(text) {
    if (!text || typeof text !== 'string')
        return null;
    const uris = text
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l => l && !l.startsWith('#') && l.includes('://'));
    if (uris.length === 0)
        return null;
    return {action: 'copy', uris};
}

export function serializeGnomeCopiedFiles(action, uris) {
    const normalizedAction = action === 'cut' ? 'cut' : 'copy';
    return `${normalizedAction}\n${uris.join('\n')}`;
}

export function buildUrlDesktopEntry(title, url) {
    const safeTitle = title.replace(/[\r\n]/g, ' ').trim();
    let safeUrl = url.replace(/[\r\n]/g, '').trim();
    if (safeUrl && !/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(safeUrl))
        safeUrl = `https://${safeUrl}`;

    return [
        '[Desktop Entry]',
        'Version=1.0',
        'Type=Link',
        `Name=${safeTitle}`,
        `URL=${safeUrl}`,
        'Icon=web-browser',
        '',
    ].join('\n');
}

// --- Recursive async operations ---

export async function copyRecursive(src, dest, cancellable = null) {
    const info = await queryInfoAsync(
        src,
        `${Gio.FILE_ATTRIBUTE_STANDARD_TYPE},${Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK}`,
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        cancellable
    );

    if (info.get_file_type() === Gio.FileType.DIRECTORY && !info.get_is_symlink()) {
        await makeDirectoryAsync(dest, cancellable);
        const enumerator = await enumerateChildrenAsync(
            src,
            `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_TYPE},${Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK}`,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            cancellable
        );
        try {
            while (true) {
                const infos = await nextFilesAsync(enumerator, 64, cancellable);
                if (!infos || infos.length === 0)
                    break;
                for (const childInfo of infos) {
                    const name = childInfo.get_name();
                    await copyRecursive(src.get_child(name), dest.get_child(name), cancellable);
                }
            }
        } finally {
            await closeEnumeratorAsync(enumerator);
        }
    } else {
        await copyFileAsync(
            src,
            dest,
            Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.ALL_METADATA,
            cancellable
        );
    }
}

export async function deleteRecursive(target, cancellable = null) {
    const info = await queryInfoAsync(
        target,
        `${Gio.FILE_ATTRIBUTE_STANDARD_TYPE},${Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK}`,
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        cancellable
    );

    if (info.get_file_type() === Gio.FileType.DIRECTORY && !info.get_is_symlink()) {
        const enumerator = await enumerateChildrenAsync(
            target,
            Gio.FILE_ATTRIBUTE_STANDARD_NAME,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            cancellable
        );
        try {
            while (true) {
                const infos = await nextFilesAsync(enumerator, 64, cancellable);
                if (!infos || infos.length === 0)
                    break;
                for (const childInfo of infos)
                    await deleteRecursive(target.get_child(childInfo.get_name()), cancellable);
            }
        } finally {
            await closeEnumeratorAsync(enumerator);
        }
    }
    await deleteFileAsync(target, cancellable);
}

export async function moveRecursive(src, dest, cancellable = null) {
    try {
        await moveFileAsync(
            src,
            dest,
            Gio.FileCopyFlags.NOFOLLOW_SYMLINKS | Gio.FileCopyFlags.ALL_METADATA,
            cancellable
        );
    } catch (e) {
        // Cross-filesystem directory move fallback
        if (e.matches && (
            e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.WOULD_RECURSE) ||
            e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.NOT_SUPPORTED) ||
            e.matches(Gio.IOErrorEnum, Gio.IOErrorEnum.INVALID_ARGUMENT)
        )) {
            await copyRecursive(src, dest, cancellable);
            await deleteRecursive(src, cancellable);
        } else {
            throw e;
        }
    }
}

// --- High-level Desktop File Operations ---

export async function createFolder(parentDirFile, name, cancellable = null) {
    const target = parentDirFile.get_child(name);
    await makeDirectoryAsync(target, cancellable);
    return target;
}

export async function createEmptyFile(parentDirFile, name, initialContent = '', cancellable = null) {
    const target = parentDirFile.get_child(name);
    const bytes = new GLib.Bytes(new TextEncoder().encode(initialContent));
    await replaceContentsAsync(target, bytes, cancellable);
    return target;
}

export async function createFromTemplate(parentDirFile, templateFile, cancellable = null) {
    const info = await queryInfoAsync(
        templateFile,
        `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_TYPE}`,
        Gio.FileQueryInfoFlags.NONE,
        cancellable
    );
    const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
    const dest = resolveUniqueChildFile(parentDirFile, info.get_name(), isDir);
    await copyRecursive(templateFile, dest, cancellable);
    return dest;
}

export async function createAppShortcut(parentDirFile, desktopAppInfo, cancellable = null) {
    const srcPath = desktopAppInfo.get_filename();
    if (!srcPath)
        throw new Error('Application has no .desktop file path.');

    const srcFile = Gio.File.new_for_path(srcPath);
    const baseName = GLib.path_get_basename(srcPath);
    const dest = resolveUniqueChildFile(parentDirFile, baseName, false);
    await copyFileAsync(srcFile, dest, Gio.FileCopyFlags.NONE, cancellable);
    await setDesktopFileTrusted(dest, true, cancellable);
    return dest;
}

export async function createUrlShortcut(parentDirFile, title, url, cancellable = null) {
    const sanitized = title.replace(/[/\\:*?"<>|]/g, '_').trim() || 'Web Link';
    const dest = resolveUniqueChildFile(parentDirFile, `${sanitized}.desktop`, false);
    const content = buildUrlDesktopEntry(title, url);
    const bytes = new GLib.Bytes(new TextEncoder().encode(content));
    await replaceContentsAsync(dest, bytes, cancellable);
    await setDesktopFileTrusted(dest, true, cancellable);
    return dest;
}

export async function renameItem(item, newName, cancellable = null) {
    if (!item.file)
        throw new Error('Cannot rename system item.');
    return setDisplayNameAsync(item.file, newName, cancellable);
}

export async function duplicateItems(items, parentDirFile, cancellable = null) {
    const created = [];
    for (const item of items) {
        if (!item.isRealFile || !item.file)
            continue;
        const dest = resolveUniqueChildFile(parentDirFile, item.fileName, item.isDirectory);
        await copyRecursive(item.file, dest, cancellable);
        created.push(dest);
    }
    return created;
}

export async function createSymlink(item, parentDirFile, cancellable = null) {
    if (!item.isRealFile || !item.path)
        return null;
    const baseName = format('Link to %s', item.fileName);
    const dest = resolveUniqueChildFile(parentDirFile, baseName, item.isDirectory);
    dest.make_symbolic_link(item.path, cancellable);
    return dest;
}

export async function copyUrisToDirectory(uris, targetDirFile, cancellable = null) {
    const created = [];
    for (const uri of uris) {
        const src = Gio.File.new_for_uri(uri);
        if (!src.query_exists(cancellable))
            continue;
        const info = await queryInfoAsync(
            src,
            `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_TYPE}`,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            cancellable
        );
        const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
        const dest = resolveUniqueChildFile(targetDirFile, info.get_name(), isDir);
        await copyRecursive(src, dest, cancellable);
        created.push(dest);
    }
    return created;
}

export async function moveUrisToDirectory(uris, targetDirFile, cancellable = null) {
    const moved = [];
    const targetPath = targetDirFile.get_path();
    for (const uri of uris) {
        const src = Gio.File.new_for_uri(uri);
        if (!src.query_exists(cancellable))
            continue;
        const srcParent = src.get_parent();
        // Skip moving onto itself or same directory without rename
        if (srcParent && targetPath && srcParent.get_path() === targetPath)
            continue;
        if (src.equal(targetDirFile))
            continue;
        // Prevent moving a folder inside itself
        if (targetPath && src.get_path() && targetPath.startsWith(`${src.get_path()}/`))
            continue;

        const info = await queryInfoAsync(
            src,
            `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_TYPE}`,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            cancellable
        );
        const isDir = info.get_file_type() === Gio.FileType.DIRECTORY;
        const dest = resolveUniqueChildFile(targetDirFile, info.get_name(), isDir);
        await moveRecursive(src, dest, cancellable);
        moved.push(dest);
    }
    return moved;
}

export async function trashItems(items, cancellable = null) {
    let count = 0;
    for (const item of items) {
        if (!item.isRealFile || !item.file)
            continue;
        await trashFileAsync(item.file, cancellable);
        count++;
    }
    return count;
}

export async function deleteItemsPermanently(items, cancellable = null) {
    let count = 0;
    for (const item of items) {
        if (!item.isRealFile || !item.file)
            continue;
        await deleteRecursive(item.file, cancellable);
        count++;
    }
    return count;
}

export async function emptyTrash(cancellable = null) {
    const trashRoot = Gio.File.new_for_uri('trash:///');
    const enumerator = await enumerateChildrenAsync(
        trashRoot,
        Gio.FILE_ATTRIBUTE_STANDARD_NAME,
        Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
        cancellable
    );
    try {
        while (true) {
            const infos = await nextFilesAsync(enumerator, 64, cancellable);
            if (!infos || infos.length === 0)
                break;
            for (const info of infos) {
                const child = trashRoot.get_child(info.get_name());
                await deleteRecursive(child, cancellable);
            }
        }
    } finally {
        await closeEnumeratorAsync(enumerator);
    }
}

export async function queryTrashCount(cancellable = null) {
    try {
        const trashRoot = Gio.File.new_for_uri('trash:///');
        const info = await queryInfoAsync(
            trashRoot,
            'trash::item-count',
            Gio.FileQueryInfoFlags.NONE,
            cancellable
        );
        if (info.has_attribute('trash::item-count'))
            return info.get_attribute_uint32('trash::item-count');
    } catch {
        // Fallback to enumeration count
    }
    try {
        const trashRoot = Gio.File.new_for_uri('trash:///');
        const enumerator = await enumerateChildrenAsync(
            trashRoot,
            Gio.FILE_ATTRIBUTE_STANDARD_NAME,
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            cancellable
        );
        let count = 0;
        try {
            while (true) {
                const infos = await nextFilesAsync(enumerator, 100, cancellable);
                if (!infos || infos.length === 0)
                    break;
                count += infos.length;
            }
        } finally {
            await closeEnumeratorAsync(enumerator);
        }
        return count;
    } catch {
        return 0;
    }
}

export async function setExecutable(file, executable, cancellable = null) {
    const info = await queryInfoAsync(
        file,
        Gio.FILE_ATTRIBUTE_UNIX_MODE,
        Gio.FileQueryInfoFlags.NONE,
        cancellable
    );
    let mode = info.get_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE);
    if (executable)
        mode |= 0o111;
    else
        mode &= ~0o111;

    const newInfo = new Gio.FileInfo();
    newInfo.set_attribute_uint32(Gio.FILE_ATTRIBUTE_UNIX_MODE, mode);
    await setAttributesAsync(file, newInfo, Gio.FileQueryInfoFlags.NONE, cancellable);
}

export async function setDesktopFileTrusted(file, trusted, cancellable = null) {
    const metaInfo = new Gio.FileInfo();
    metaInfo.set_attribute_string('metadata::trusted', trusted ? 'true' : 'false');
    try {
        await setAttributesAsync(file, metaInfo, Gio.FileQueryInfoFlags.NONE, cancellable);
    } catch {
        // GVFS metadata daemon may not be running on some setups; unix exec bit still handles trust.
    }
    await setExecutable(file, trusted, cancellable);
}

export async function compressItemsToZip(items, parentDirFile, cancellable = null) {
    const valid = items.filter(i => i.isRealFile && i.fileName);
    if (valid.length === 0)
        return null;

    const zipBin = GLib.find_program_in_path('zip');
    if (!zipBin)
        throw new Error('zip command is not installed.');

    const baseName = valid.length === 1
        ? `${splitNameAndExtension(valid[0].fileName, valid[0].isDirectory).stem}.zip`
        : 'Archive.zip';
    const dest = resolveUniqueChildFile(parentDirFile, baseName, false);
    const cwd = parentDirFile.get_path();
    const argv = [zipBin, '-r', dest.get_path(), ...valid.map(i => i.fileName)];
    await runSubprocessAsync(argv, cwd, cancellable);
    return dest;
}

export async function extractArchiveHere(item, parentDirFile, cancellable = null) {
    if (!item.isRealFile || !item.path)
        return null;

    const lower = item.fileName.toLowerCase();
    const {stem} = splitNameAndExtension(item.fileName, false);
    const destDir = resolveUniqueChildFile(parentDirFile, stem || 'Extracted', true);
    await makeDirectoryAsync(destDir, cancellable);
    const destPath = destDir.get_path();

    try {
        if (lower.endsWith('.zip')) {
            const unzipBin = GLib.find_program_in_path('unzip');
            if (!unzipBin)
                throw new Error('unzip is not installed.');
            await runSubprocessAsync([unzipBin, '-o', item.path, '-d', destPath], destPath, cancellable);
        } else if (
            lower.endsWith('.tar') || lower.endsWith('.tar.gz') || lower.endsWith('.tgz') ||
            lower.endsWith('.tar.xz') || lower.endsWith('.txz') || lower.endsWith('.tar.bz2') ||
            lower.endsWith('.tbz2') || lower.endsWith('.tar.zst')
        ) {
            const tarBin = GLib.find_program_in_path('tar');
            if (!tarBin)
                throw new Error('tar is not installed.');
            await runSubprocessAsync([tarBin, '-xf', item.path, '-C', destPath], destPath, cancellable);
        } else {
            const sevenZip = GLib.find_program_in_path('7z') || GLib.find_program_in_path('7za');
            if (!sevenZip)
                throw new Error('7z is not installed.');
            await runSubprocessAsync([sevenZip, 'x', '-y', `-o${destPath}`, item.path], destPath, cancellable);
        }
        return destDir;
    } catch (e) {
        // Clean empty target dir if extraction failed
        try {
            await deleteRecursive(destDir);
        } catch {
            // Ignore cleanup failure
        }
        throw e;
    }
}

export async function calculateDirectoryStats(dirFile, cancellable = null) {
    let totalBytes = 0;
    let totalItems = 0;
    const queue = [dirFile];

    while (queue.length > 0) {
        if (cancellable?.is_cancelled())
            break;
        const current = queue.shift();
        let enumerator;
        try {
            enumerator = await enumerateChildrenAsync(
                current,
                `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_TYPE},${Gio.FILE_ATTRIBUTE_STANDARD_SIZE},${Gio.FILE_ATTRIBUTE_STANDARD_IS_SYMLINK}`,
                Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
                cancellable
            );
        } catch {
            continue;
        }
        try {
            while (true) {
                if (cancellable?.is_cancelled())
                    break;
                const infos = await nextFilesAsync(enumerator, 100, cancellable);
                if (!infos || infos.length === 0)
                    break;
                for (const info of infos) {
                    totalItems++;
                    if (info.get_file_type() === Gio.FileType.DIRECTORY && !info.get_is_symlink())
                        queue.push(current.get_child(info.get_name()));
                    else
                        totalBytes += info.get_size();
                }
            }
        } finally {
            await closeEnumeratorAsync(enumerator);
        }
    }
    return {totalBytes, totalItems};
}

export function listUserTemplates() {
    const templatesDir = GLib.get_user_special_dir(GLib.UserDirectory.DIRECTORY_TEMPLATES);
    const homeDir = GLib.get_home_dir();
    if (!templatesDir || templatesDir === homeDir)
        return [];

    const dirFile = Gio.File.new_for_path(templatesDir);
    if (!dirFile.query_exists(null))
        return [];

    const results = [];
    try {
        const enumerator = dirFile.enumerate_children(
            `${Gio.FILE_ATTRIBUTE_STANDARD_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_DISPLAY_NAME},${Gio.FILE_ATTRIBUTE_STANDARD_IS_HIDDEN},${Gio.FILE_ATTRIBUTE_STANDARD_ICON}`,
            Gio.FileQueryInfoFlags.NONE,
            null
        );
        let info;
        while ((info = enumerator.next_file(null)) !== null) {
            if (info.get_is_hidden() || info.get_name().startsWith('.'))
                continue;
            results.push({
                name: info.get_display_name() || info.get_name(),
                file: dirFile.get_child(info.get_name()),
                icon: info.get_icon(),
            });
        }
        enumerator.close(null);
    } catch {
        return [];
    }
    results.sort((a, b) => a.name.localeCompare(b.name));
    return results;
}

// --- Launching apps, files, and terminals ---

function makeLaunchContext() {
    if (typeof global !== 'undefined' && typeof global.create_app_launch_context === 'function')
        return global.create_app_launch_context(0, -1);
    return new Gio.AppLaunchContext();
}

export function openItem(item, extraFiles = null, extensionPath = null) {
    const ctx = makeLaunchContext();

    if (item.kind === ITEM_KIND.COMPUTER) {
        openThisPcWindow(extensionPath);
        return;
    }
    if (item.kind === ITEM_KIND.TRASH) {
        Gio.AppInfo.launch_default_for_uri('trash:///', ctx);
        return;
    }
    if (item.kind === ITEM_KIND.HOME || item.kind === ITEM_KIND.VOLUME) {
        if (item.uri)
            Gio.AppInfo.launch_default_for_uri(item.uri, ctx);
        return;
    }

    if (item.isDesktopFile) {
        if (item.desktopUrl) {
            Gio.AppInfo.launch_default_for_uri(item.desktopUrl, ctx);
            return;
        }
        if (!item.isTrustedLauncher) {
            const err = new Error('UNTRUSTED_LAUNCHER');
            err.code = 'UNTRUSTED_LAUNCHER';
            throw err;
        }
        if (item.desktopAppInfo) {
            item.desktopAppInfo.launch(extraFiles || [], ctx);
            return;
        }
    }

    if (item.uri)
        Gio.AppInfo.launch_default_for_uri(item.uri, ctx);
}

export function openItemsWithApp(items, appInfo) {
    const files = items.filter(i => i.file).map(i => i.file);
    if (files.length === 0)
        return;
    appInfo.launch(files, makeLaunchContext());
}

export function runExecutableItem(item) {
    if (!item.path)
        return;
    const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
    const parent = item.file?.get_parent()?.get_path();
    if (parent)
        launcher.set_cwd(parent);
    launcher.spawnv([item.path]);
}

export function openFolderInFiles(dirPath) {
    const file = Gio.File.new_for_path(dirPath);
    Gio.AppInfo.launch_default_for_uri(file.get_uri(), makeLaunchContext());
}

export function openThisPcWindow(extensionPath = null) {
    const scriptPath = extensionPath
        ? GLib.build_filenamev([extensionPath, 'this-pc.js'])
        : null;
    const gjsBin = GLib.find_program_in_path('gjs');

    if (gjsBin && scriptPath && GLib.file_test(scriptPath, GLib.FileTest.IS_REGULAR)) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.spawnv([gjsBin, '-m', scriptPath]);
        return;
    }

    // Fallback to Nautilus "Other Locations" if standalone window script is unavailable
    openOtherLocationsInFiles();
}

export function openOtherLocationsInFiles() {
    Gio.AppInfo.launch_default_for_uri('other-locations:///', makeLaunchContext());
}

export function openDisksUtility() {
    const disksBin = GLib.find_program_in_path('gnome-disks');
    if (disksBin) {
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.spawnv([disksBin]);
        return true;
    }
    return false;
}

export function openInTerminal(dirPath, customCommand = '') {
    const trimmed = (customCommand || '').trim();
    if (trimmed.length > 0) {
        const [, argv] = GLib.shell_parse_argv(trimmed);
        const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
        launcher.set_cwd(dirPath);
        launcher.spawnv(argv);
        return true;
    }

    const candidates = [
        {bin: 'ptyxis', args: ['--new-window', `--working-directory=${dirPath}`]},
        {bin: 'kgx', args: [`--working-directory=${dirPath}`]},
        {bin: 'gnome-terminal', args: [`--working-directory=${dirPath}`]},
        {bin: 'kitty', args: ['--directory', dirPath]},
        {bin: 'alacritty', args: ['--working-directory', dirPath]},
        {bin: 'konsole', args: ['--workdir', dirPath]},
        {bin: 'foot', args: [`--working-directory=${dirPath}`]},
        {bin: 'wezterm', args: ['start', '--cwd', dirPath]},
        {bin: 'xfce4-terminal', args: [`--working-directory=${dirPath}`]},
        {bin: 'xterm', args: []},
    ];

    for (const candidate of candidates) {
        const binPath = GLib.find_program_in_path(candidate.bin);
        if (binPath) {
            const launcher = new Gio.SubprocessLauncher({flags: Gio.SubprocessFlags.NONE});
            launcher.set_cwd(dirPath);
            launcher.spawnv([binPath, ...candidate.args]);
            return true;
        }
    }
    return false;
}

export function getAppsForContentType(contentType) {
    if (!contentType)
        return [];
    try {
        return Gio.AppInfo.get_all_for_type(contentType) || [];
    } catch {
        return [];
    }
}

export function getAllInstalledApps() {
    try {
        return Gio.AppInfo.get_all()
            .filter(app => app.should_show() && app instanceof GioUnix.DesktopAppInfo && app.get_filename())
            .sort((a, b) => (a.get_display_name() || '').localeCompare(b.get_display_name() || ''));
    } catch {
        return [];
    }
}

export async function ejectOrUnmountMount(mount) {
    return new Promise((resolve, reject) => {
        if (mount.can_eject()) {
            mount.eject_with_operation(Gio.MountUnmountFlags.NONE, null, null, (obj, res) => {
                try {
                    resolve(obj.eject_with_operation_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
        } else if (mount.can_unmount()) {
            mount.unmount_with_operation(Gio.MountUnmountFlags.NONE, null, null, (obj, res) => {
                try {
                    resolve(obj.unmount_with_operation_finish(res));
                } catch (e) {
                    reject(e);
                }
            });
        } else {
            reject(new Error('Volume cannot be ejected or unmounted.'));
        }
    });
}

// --- Clipboard Integration (works seamlessly with Nautilus / Files) ---

export function getInternalClipboardState() {
    return {
        action: _internalClipboard.action,
        uris: [..._internalClipboard.uris],
    };
}

export function clearInternalCutState() {
    if (_internalClipboard.action === 'cut') {
        _internalClipboard.action = null;
        _internalClipboard.uris = [];
    }
}

export function setClipboardFiles(stClipboard, action, items) {
    const uris = items.filter(i => i.isRealFile && i.uri).map(i => i.uri);
    if (uris.length === 0)
        return false;

    const payload = serializeGnomeCopiedFiles(action, uris);
    _internalClipboard = {action: action === 'cut' ? 'cut' : 'copy', uris};

    if (stClipboard) {
        const bytes = new GLib.Bytes(new TextEncoder().encode(payload));
        // St.ClipboardType.CLIPBOARD === 1
        stClipboard.set_content(1, MIME_GNOME_COPIED, bytes);
    }
    return true;
}

export function copyTextToClipboard(stClipboard, text) {
    if (!stClipboard || !text)
        return;
    _internalClipboard = {action: null, uris: []};
    stClipboard.set_text(1, text);
}

export function hasClipboardFiles(stClipboard) {
    if (stClipboard) {
        try {
            const mimes = stClipboard.get_mimetypes(1) || [];
            if (mimes.includes(MIME_GNOME_COPIED) || mimes.includes(MIME_URI_LIST))
                return true;
        } catch {
            // Fall through to internal mirror
        }
    }
    return _internalClipboard.uris.length > 0;
}

export function getClipboardFilesAsync(stClipboard) {
    return new Promise(resolve => {
        if (!stClipboard) {
            resolve(_internalClipboard.uris.length > 0 ? getInternalClipboardState() : null);
            return;
        }

        let mimes = [];
        try {
            mimes = stClipboard.get_mimetypes(1) || [];
        } catch {
            mimes = [];
        }

        const tryGnomeCopied = () => {
            stClipboard.get_content(1, MIME_GNOME_COPIED, (_cb, bytes) => {
                if (bytes && bytes.get_size() > 0) {
                    const text = new TextDecoder('utf-8').decode(bytes.toArray());
                    const parsed = parseGnomeCopiedFiles(text);
                    if (parsed) {
                        resolve(parsed);
                        return;
                    }
                }
                if (mimes.includes(MIME_URI_LIST))
                    tryUriList();
                else
                    resolve(_internalClipboard.uris.length > 0 ? getInternalClipboardState() : null);
            });
        };

        const tryUriList = () => {
            stClipboard.get_content(1, MIME_URI_LIST, (_cb, bytes) => {
                if (bytes && bytes.get_size() > 0) {
                    const text = new TextDecoder('utf-8').decode(bytes.toArray());
                    const parsed = parseUriList(text);
                    if (parsed) {
                        resolve(parsed);
                        return;
                    }
                }
                resolve(_internalClipboard.uris.length > 0 ? getInternalClipboardState() : null);
            });
        };

        if (mimes.includes(MIME_GNOME_COPIED))
            tryGnomeCopied();
        else if (mimes.includes(MIME_URI_LIST))
            tryUriList();
        else
            resolve(_internalClipboard.uris.length > 0 ? getInternalClipboardState() : null);
    });
}
