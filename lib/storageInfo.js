// Collects quick user folders, local mounted/unmounted drives with disk space, network drives, and system info.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {formatFileSize} from './constants.js';
import {_} from './i18n.js';

const NETWORK_FS_TYPES = new Set([
    'cifs', 'smb', 'smb3', 'smbfs', 'nfs', 'nfs4',
    'sshfs', 'fuse.sshfs', 'davfs', 'fuse.davfs',
    'fuse.rclone', 'glusterfs', 'ceph', 'afpfs', 'ncpfs',
]);

const IGNORED_FS_TYPES = new Set([
    'proc', 'sysfs', 'devtmpfs', 'tmpfs', 'devpts', 'cgroup', 'cgroup2',
    'pstore', 'efivarfs', 'bpf', 'autofs', 'mqueue', 'hugetlbfs', 'debugfs',
    'tracefs', 'fusectl', 'configfs', 'ramfs', 'securityfs', 'selinuxfs',
    'squashfs', 'overlay', 'nsfs', 'rpc_pipefs', 'binfmt_misc', 'fuse.portal',
    'fuse.gvfsd-fuse',
]);

const IGNORED_MOUNT_PREFIXES = [
    '/boot', '/dev', '/proc', '/sys', '/etc', '/usr', '/bin', '/sbin', '/lib', '/lib64',
    '/var', '/snap', '/ostree', '/sysroot',
    '/run/credentials', '/run/user', '/run/stratisd',
];

function decodeProcMountField(str) {
    return str
        .replace(/\\040/g, ' ')
        .replace(/\\011/g, '\t')
        .replace(/\\012/g, '\n')
        .replace(/\\134/g, '\\');
}

export function readProcMounts() {
    const entries = [];
    try {
        const [ok, bytes] = GLib.file_get_contents('/proc/mounts');
        if (!ok || !bytes)
            return entries;
        const text = new TextDecoder('utf-8').decode(bytes);
        for (const line of text.split('\n')) {
            if (!line.trim())
                continue;
            const parts = line.split(' ');
            if (parts.length < 3)
                continue;
            entries.push({
                device: decodeProcMountField(parts[0]),
                mountPoint: decodeProcMountField(parts[1]),
                fsType: parts[2],
            });
        }
    } catch {
        // Ignore if /proc/mounts unavailable
    }
    return entries;
}

export function queryFilesystemSpace(file) {
    if (!file)
        return null;
    try {
        const attrs = [
            Gio.FILE_ATTRIBUTE_FILESYSTEM_SIZE,
            Gio.FILE_ATTRIBUTE_FILESYSTEM_FREE,
            Gio.FILE_ATTRIBUTE_FILESYSTEM_USED,
            Gio.FILE_ATTRIBUTE_FILESYSTEM_TYPE,
        ].join(',');
        const info = file.query_filesystem_info(attrs, null);
        const total = info.has_attribute(Gio.FILE_ATTRIBUTE_FILESYSTEM_SIZE)
            ? info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_FILESYSTEM_SIZE)
            : 0;
        const free = info.has_attribute(Gio.FILE_ATTRIBUTE_FILESYSTEM_FREE)
            ? info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_FILESYSTEM_FREE)
            : 0;
        let used = info.has_attribute(Gio.FILE_ATTRIBUTE_FILESYSTEM_USED)
            ? info.get_attribute_uint64(Gio.FILE_ATTRIBUTE_FILESYSTEM_USED)
            : Math.max(0, total - free);
        if (used === 0 && total > 0 && free < total)
            used = Math.max(0, total - free);
        const fsType = info.has_attribute(Gio.FILE_ATTRIBUTE_FILESYSTEM_TYPE)
            ? info.get_attribute_string(Gio.FILE_ATTRIBUTE_FILESYSTEM_TYPE)
            : '';

        if (total <= 0)
            return null;

        const usedPercent = Math.max(0, Math.min(100, Math.round(((total - free) / total) * 100)));
        return {
            totalBytes: total,
            freeBytes: free,
            usedBytes: used,
            usedPercent,
            fsType,
        };
    } catch {
        return null;
    }
}

export function getQuickFolders() {
    const home = GLib.get_home_dir();
    const specs = [
        {name: _('Home'), path: home, icon: 'user-home'},
        {name: _('Desktop'), dir: GLib.UserDirectory.DIRECTORY_DESKTOP, icon: 'user-desktop'},
        {name: _('Documents'), dir: GLib.UserDirectory.DIRECTORY_DOCUMENTS, icon: 'folder-documents'},
        {name: _('Downloads'), dir: GLib.UserDirectory.DIRECTORY_DOWNLOAD, icon: 'folder-download'},
        {name: _('Pictures'), dir: GLib.UserDirectory.DIRECTORY_PICTURES, icon: 'folder-pictures'},
        {name: _('Music'), dir: GLib.UserDirectory.DIRECTORY_MUSIC, icon: 'folder-music'},
        {name: _('Videos'), dir: GLib.UserDirectory.DIRECTORY_VIDEOS, icon: 'folder-videos'},
    ];

    const seen = new Set();
    const result = [];
    for (const spec of specs) {
        const p = spec.path || GLib.get_user_special_dir(spec.dir);
        if (!p || seen.has(p))
            continue;
        if (spec.dir !== undefined && p === home)
            continue;
        if (!GLib.file_test(p, GLib.FileTest.IS_DIR))
            continue;
        seen.add(p);
        result.push({
            name: spec.name,
            path: p,
            uri: Gio.File.new_for_path(p).get_uri(),
            iconName: spec.icon,
        });
    }
    return result;
}

export function readNetworkBookmarks() {
    const bookmarksPath = GLib.build_filenamev([
        GLib.get_user_config_dir(),
        'gtk-3.0',
        'bookmarks',
    ]);
    const results = [];
    if (!GLib.file_test(bookmarksPath, GLib.FileTest.IS_REGULAR))
        return results;

    try {
        const [ok, bytes] = GLib.file_get_contents(bookmarksPath);
        if (!ok || !bytes)
            return results;
        const text = new TextDecoder('utf-8').decode(bytes);
        for (const rawLine of text.split('\n')) {
            const line = rawLine.trim();
            if (!line)
                continue;
            const spaceIdx = line.indexOf(' ');
            const uri = spaceIdx > 0 ? line.slice(0, spaceIdx) : line;
            const customLabel = spaceIdx > 0 ? line.slice(spaceIdx + 1).trim() : '';
            if (!uri.includes('://') || uri.startsWith('file://'))
                continue;
            let label = customLabel;
            if (!label) {
                try {
                    label = decodeURIComponent(uri.replace(/^[a-zA-Z0-9+.-]+:\/\//, '').replace(/\/$/, ''));
                } catch {
                    label = uri;
                }
            }
            results.push({uri, name: label || uri});
        }
    } catch {
        // Ignore bookmark read failure
    }
    return results;
}

export function isNetworkUri(uri) {
    if (!uri)
        return false;
    return !uri.startsWith('file://');
}

export function collectStorageSnapshot(volumeMonitor = null) {
    const vm = volumeMonitor || Gio.VolumeMonitor.get();
    const procMounts = readProcMounts();
    const procByPath = new Map();
    for (const entry of procMounts)
        procByPath.set(entry.mountPoint, entry);

    const localDrives = [];
    const unmountedVolumes = [];
    const networkLocations = [];

    const seenDevices = new Set();
    const seenPaths = new Set();
    const seenNetworkUris = new Set();

    // 1. Always include Root System Drive ("/") first
    const rootFile = Gio.File.new_for_path('/');
    const rootProc = procByPath.get('/');
    const rootSpace = queryFilesystemSpace(rootFile);
    if (rootProc?.device)
        seenDevices.add(rootProc.device);
    seenPaths.add('/');
    localDrives.push({
        id: 'local:/',
        name: _('System Drive'),
        subtitle: '/',
        path: '/',
        uri: 'file:///',
        fsType: rootProc?.fsType || rootSpace?.fsType || '',
        space: rootSpace,
        gicon: new Gio.ThemedIcon({name: 'drive-harddisk'}),
        isSystem: true,
        isMounted: true,
        canEject: false,
        canUnmount: false,
        mount: null,
        volume: null,
    });

    // 2. Gio.VolumeMonitor mounted volumes (USB, external drives, mounted partitions, GVFS network shares)
    const mounts = vm.get_mounts() || [];
    for (const mount of mounts) {
        if (mount.is_shadowed())
            continue;
        const root = mount.get_root();
        const uri = root ? root.get_uri() : '';
        const path = root ? root.get_path() : null;
        const procInfo = path ? procByPath.get(path) : null;
        const isNet = isNetworkUri(uri) || (procInfo && NETWORK_FS_TYPES.has(procInfo.fsType));

        if (isNet) {
            if (uri)
                seenNetworkUris.add(uri);
            const space = queryFilesystemSpace(root);
            networkLocations.push({
                id: `net:${uri || mount.get_name()}`,
                name: mount.get_name() || uri,
                subtitle: uri || path || '',
                path,
                uri,
                fsType: procInfo?.fsType || space?.fsType || (uri.split('://')[0] || '').toUpperCase(),
                space,
                gicon: mount.get_icon() || new Gio.ThemedIcon({name: 'folder-remote'}),
                isMounted: true,
                isBookmarkOnly: false,
                canUnmount: mount.can_unmount() || mount.can_eject(),
                mount,
            });
            continue;
        }

        if (path && (seenPaths.has(path) || IGNORED_MOUNT_PREFIXES.some(p => path === p || path.startsWith(`${p}/`))))
            continue;
        if (procInfo?.device && seenDevices.has(procInfo.device))
            continue;

        if (path)
            seenPaths.add(path);
        if (procInfo?.device)
            seenDevices.add(procInfo.device);

        const space = queryFilesystemSpace(root);
        localDrives.push({
            id: `mount:${uri || mount.get_name()}`,
            name: mount.get_name() || (path ? GLib.path_get_basename(path) : _('Local Drive')),
            subtitle: path || uri,
            path,
            uri,
            fsType: procInfo?.fsType || space?.fsType || '',
            space,
            gicon: mount.get_icon() || new Gio.ThemedIcon({name: 'drive-removable-media'}),
            isSystem: false,
            isMounted: true,
            canEject: mount.can_eject(),
            canUnmount: mount.can_unmount(),
            mount,
            volume: mount.get_volume(),
        });
    }

    // 3. Additional mounted kernel filesystems from /proc/mounts (e.g. fstab /mnt/data, NFS, CIFS)
    for (const entry of procMounts) {
        if (IGNORED_FS_TYPES.has(entry.fsType))
            continue;
        if (seenPaths.has(entry.mountPoint))
            continue;
        if (IGNORED_MOUNT_PREFIXES.some(p => entry.mountPoint === p || entry.mountPoint.startsWith(`${p}/`)))
            continue;

        const isNet = NETWORK_FS_TYPES.has(entry.fsType);
        const file = Gio.File.new_for_path(entry.mountPoint);
        const uri = file.get_uri();
        const space = queryFilesystemSpace(file);

        if (isNet) {
            if (seenNetworkUris.has(uri))
                continue;
            seenNetworkUris.add(uri);
            networkLocations.push({
                id: `netfs:${entry.mountPoint}`,
                name: GLib.path_get_basename(entry.mountPoint) || entry.device,
                subtitle: `${entry.device} → ${entry.mountPoint}`,
                path: entry.mountPoint,
                uri,
                fsType: entry.fsType,
                space,
                gicon: new Gio.ThemedIcon({name: 'network-server'}),
                isMounted: true,
                isBookmarkOnly: false,
                canUnmount: false,
                mount: null,
            });
            continue;
        }

        // Deduplicate same block device (e.g. btrfs /home subvolume sharing /dev/dm-0 with /)
        if (entry.device.startsWith('/dev/') && seenDevices.has(entry.device))
            continue;
        if (!entry.device.startsWith('/dev/'))
            continue;

        seenDevices.add(entry.device);
        seenPaths.add(entry.mountPoint);
        localDrives.push({
            id: `proc:${entry.mountPoint}`,
            name: GLib.path_get_basename(entry.mountPoint) || entry.mountPoint,
            subtitle: entry.mountPoint,
            path: entry.mountPoint,
            uri,
            fsType: entry.fsType,
            space,
            gicon: new Gio.ThemedIcon({name: 'drive-harddisk'}),
            isSystem: false,
            isMounted: true,
            canEject: false,
            canUnmount: false,
            mount: null,
            volume: null,
        });
    }

    // 4. Unmounted local volumes/partitions (can be mounted in 1 click!)
    const volumes = vm.get_volumes() || [];
    for (const vol of volumes) {
        if (vol.get_mount() !== null)
            continue;
        if (!vol.can_mount())
            continue;
        unmountedVolumes.push({
            id: `vol:${vol.get_uuid() || vol.get_name()}`,
            name: vol.get_name() || _('Unmounted Drive'),
            subtitle: _('Not mounted — click Mount to access'),
            gicon: vol.get_icon() || new Gio.ThemedIcon({name: 'drive-harddisk'}),
            isMounted: false,
            volume: vol,
        });
    }

    // 5. Saved GTK network bookmarks not yet mounted
    const bookmarks = readNetworkBookmarks();
    for (const bm of bookmarks) {
        if (seenNetworkUris.has(bm.uri))
            continue;
        seenNetworkUris.add(bm.uri);
        networkLocations.push({
            id: `bm:${bm.uri}`,
            name: bm.name,
            subtitle: bm.uri,
            path: null,
            uri: bm.uri,
            fsType: (bm.uri.split('://')[0] || 'NET').toUpperCase(),
            space: null,
            gicon: new Gio.ThemedIcon({name: 'folder-remote'}),
            isMounted: false,
            isBookmarkOnly: true,
            canUnmount: false,
            mount: null,
        });
    }

    // Compute totals across mounted local drives
    let totalBytes = 0;
    let freeBytes = 0;
    for (const d of localDrives) {
        if (d.space) {
            totalBytes += d.space.totalBytes;
            freeBytes += d.space.freeBytes;
        }
    }

    return {
        folders: getQuickFolders(),
        localDrives,
        unmountedVolumes,
        networkLocations,
        summary: {
            hostname: GLib.get_host_name(),
            osName: readOsPrettyName(),
            memoryText: readTotalMemoryText(),
            totalStorageText: totalBytes > 0 ? formatFileSize(totalBytes) : '—',
            freeStorageText: freeBytes > 0 ? formatFileSize(freeBytes) : '—',
        },
    };
}

function readOsPrettyName() {
    try {
        const [ok, bytes] = GLib.file_get_contents('/etc/os-release');
        if (!ok || !bytes)
            return 'Linux';
        const text = new TextDecoder('utf-8').decode(bytes);
        const match = text.match(/^PRETTY_NAME="?([^"\n]+)"?/m);
        return match ? match[1] : 'Linux';
    } catch {
        return 'Linux';
    }
}

function readTotalMemoryText() {
    try {
        const [ok, bytes] = GLib.file_get_contents('/proc/meminfo');
        if (!ok || !bytes)
            return '—';
        const text = new TextDecoder('utf-8').decode(bytes);
        const match = text.match(/^MemTotal:\s+(\d+)\s+kB/m);
        if (!match)
            return '—';
        return formatFileSize(Number(match[1]) * 1024);
    } catch {
        return '—';
    }
}
