// Automated smoke & unit test suite runnable directly with `gjs -m tests/smoke_test.mjs`.
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

import {
    FILL_DIRECTION,
    ITEM_KIND,
    SORT_BY,
    SORT_ORDER,
    START_CORNER,
    formatFileSize,
    formatPermissions,
    isArchiveName,
    splitNameAndExtension,
} from '../lib/constants.js';
import {DesktopItem, FILE_QUERY_ATTRIBUTES, sortDesktopItems} from '../lib/desktopItem.js';
import {
    buildUrlDesktopEntry,
    compressItemsToZip,
    copyRecursive,
    createEmptyFile,
    createFolder,
    createSymlink,
    createUrlShortcut,
    deleteRecursive,
    extractArchiveHere,
    moveRecursive,
    parseGnomeCopiedFiles,
    parseUriList,
    renameItem,
    resolveUniqueChildFile,
    serializeGnomeCopiedFiles,
    setExecutable,
} from '../lib/fileOperations.js';
import {
    cellKey,
    cellToCoords,
    computeGridMetrics,
    coordsToCell,
    findNearestFreeCell,
    findNextFreeCell,
    findSpatialNeighbor,
    getOrderedSlots,
    rectsIntersect,
} from '../lib/gridMath.js';
import {_, format} from '../lib/i18n.js';
import {findIconFileOnDisk, resolveGIcon} from '../lib/iconResolver.js';
import {PositionStore} from '../lib/positionStore.js';
import {collectStorageSnapshot, isNetworkUri} from '../lib/storageInfo.js';

let passed = 0;
let failed = 0;

function assert(cond, msg) {
    if (!cond) {
        failed++;
        console.error(`FAIL: ${msg}`);
        throw new Error(`Assertion failed: ${msg}`);
    }
    passed++;
}

function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
        failed++;
        console.error(`FAIL: ${msg} (expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)})`);
        throw new Error(`Assertion failed: ${msg}`);
    }
    passed++;
}

async function runTests() {
    console.log('Running Desktop Icons (Windows Style) test suite...');

    // 1. Constants & Helpers
    assertEqual(splitNameAndExtension('report.pdf').stem, 'report', 'splitNameAndExtension simple stem');
    assertEqual(splitNameAndExtension('report.pdf').ext, '.pdf', 'splitNameAndExtension simple ext');
    assertEqual(splitNameAndExtension('backup.tar.gz').stem, 'backup', 'splitNameAndExtension compound stem');
    assertEqual(splitNameAndExtension('backup.tar.gz').ext, '.tar.gz', 'splitNameAndExtension compound ext');
    assertEqual(splitNameAndExtension('.bashrc').stem, '.bashrc', 'splitNameAndExtension dotfile stem');
    assertEqual(splitNameAndExtension('.bashrc').ext, '', 'splitNameAndExtension dotfile ext');
    assertEqual(splitNameAndExtension('my.folder', true).stem, 'my.folder', 'splitNameAndExtension folder');
    assert(isArchiveName('test.zip'), 'isArchiveName .zip');
    assert(isArchiveName('backup.TAR.GZ'), 'isArchiveName .TAR.GZ');
    assert(!isArchiveName('notes.txt'), 'isArchiveName rejects .txt');
    assertEqual(formatFileSize(512), '512 B', 'formatFileSize bytes');
    assertEqual(formatFileSize(1536), '1.50 KB', 'formatFileSize KB');
    assertEqual(formatPermissions(0o100755), 'rwxr-xr-x (755)', 'formatPermissions 755');

    // 2. i18n
    assert(typeof _('View') === 'string' && _('View').length > 0, 'i18n translates strings');
    assert(format('Open (%d items)', 3).includes('3'), 'i18n format replaces %d');

    // 3. Grid Math
    const metrics = computeGridMetrics(1920, 1040, 100, 100, 10, 12);
    assert(metrics.cols >= 15 && metrics.rows >= 8, 'computeGridMetrics sane grid dimensions');

    for (let c = 0; c < 4; c++) {
        for (let r = 0; r < 4; r++) {
            const {x, y} = cellToCoords(c, r, metrics);
            const roundTrip = coordsToCell(x + metrics.cellWidth / 2, y + metrics.cellHeight / 2, metrics);
            assertEqual(roundTrip.col, c, `cellToCoords->coordsToCell col (${c},${r})`);
            assertEqual(roundTrip.row, r, `cellToCoords->coordsToCell row (${c},${r})`);
        }
    }

    const slotsTL = getOrderedSlots(3, 2, START_CORNER.TOP_LEFT, FILL_DIRECTION.VERTICAL);
    assertEqual(slotsTL[0].col, 0, 'TOP_LEFT vertical slot 0 col');
    assertEqual(slotsTL[0].row, 0, 'TOP_LEFT vertical slot 0 row');
    assertEqual(slotsTL[1].col, 0, 'TOP_LEFT vertical slot 1 col');
    assertEqual(slotsTL[1].row, 1, 'TOP_LEFT vertical slot 1 row');
    assertEqual(slotsTL[2].col, 1, 'TOP_LEFT vertical slot 2 col');

    const slotsBR = getOrderedSlots(3, 2, START_CORNER.BOTTOM_RIGHT, FILL_DIRECTION.HORIZONTAL);
    assertEqual(slotsBR[0].col, 2, 'BOTTOM_RIGHT horizontal slot 0 col');
    assertEqual(slotsBR[0].row, 1, 'BOTTOM_RIGHT horizontal slot 0 row');
    assertEqual(slotsBR[1].col, 1, 'BOTTOM_RIGHT horizontal slot 1 col');

    const occupied = new Set([cellKey(0, 0), cellKey(0, 1)]);
    const nextFree = findNextFreeCell(3, 2, START_CORNER.TOP_LEFT, FILL_DIRECTION.VERTICAL, occupied);
    assertEqual(nextFree.col, 1, 'findNextFreeCell skips occupied column');
    assertEqual(nextFree.row, 0, 'findNextFreeCell finds row 0');

    const nearest = findNearestFreeCell(0, 0, 3, 2, occupied);
    assertEqual(nearest.col, 1, 'findNearestFreeCell col');
    assertEqual(nearest.row, 0, 'findNearestFreeCell row');

    assert(rectsIntersect({x: 0, y: 0, width: 50, height: 50}, {x: 25, y: 25, width: 50, height: 50}), 'rectsIntersect true');
    assert(!rectsIntersect({x: 0, y: 0, width: 50, height: 50}, {x: 60, y: 0, width: 50, height: 50}), 'rectsIntersect false');

    const neighbor = findSpatialNeighbor(
        {id: 'a', x: 0, y: 0},
        'right',
        [{id: 'a', x: 0, y: 0}, {id: 'b', x: 110, y: 0}, {id: 'c', x: 110, y: 200}]
    );
    assertEqual(neighbor.id, 'b', 'findSpatialNeighbor prefers aligned neighbor');

    // 4. Clipboard serialization & parsing
    const serialized = serializeGnomeCopiedFiles('cut', ['file:///tmp/a.txt', 'file:///tmp/b.txt']);
    const parsedGnome = parseGnomeCopiedFiles(serialized);
    assertEqual(parsedGnome.action, 'cut', 'parseGnomeCopiedFiles action');
    assertEqual(parsedGnome.uris.length, 2, 'parseGnomeCopiedFiles uris length');

    const parsedUri = parseUriList('# comment\r\nfile:///tmp/one.png\r\nfile:///tmp/two.png\r\n');
    assertEqual(parsedUri.action, 'copy', 'parseUriList defaults to copy');
    assertEqual(parsedUri.uris.length, 2, 'parseUriList uris length');

    const urlDesktop = buildUrlDesktopEntry('Example', 'example.com');
    assert(urlDesktop.includes('URL=https://example.com'), 'buildUrlDesktopEntry prepends https://');

    // 5. DesktopItem sorting
    const computer = DesktopItem.createComputerItem();
    const home = DesktopItem.createHomeItem();
    const trash = DesktopItem.createTrashItem(4);
    assert(trash.getDisplayLabel().includes('4'), 'Trash label includes count');
    assert(computer.kind === ITEM_KIND.COMPUTER, 'Computer item kind is computer');

    const folderA = new DesktopItem({id: 'f:a', kind: ITEM_KIND.FILE, fileName: 'Beta', rawDisplayName: 'Beta', fileType: Gio.FileType.DIRECTORY, size: 0, modifiedTime: 10});
    const file1 = new DesktopItem({id: 'f:1', kind: ITEM_KIND.FILE, fileName: 'file2.txt', rawDisplayName: 'file2.txt', fileType: Gio.FileType.REGULAR, size: 500, modifiedTime: 30, contentType: 'text/plain'});
    const file2 = new DesktopItem({id: 'f:2', kind: ITEM_KIND.FILE, fileName: 'file10.txt', rawDisplayName: 'file10.txt', fileType: Gio.FileType.REGULAR, size: 100, modifiedTime: 20, contentType: 'text/plain'});

    const sortedName = sortDesktopItems([file2, trash, file1, folderA, home, computer], {sortBy: SORT_BY.NAME, sortOrder: SORT_ORDER.ASCENDING, foldersFirst: true});
    assertEqual(sortedName[0].id, 'system:computer', 'This PC sorts first');
    assertEqual(sortedName[1].id, 'system:home', 'Home sorts second');
    assertEqual(sortedName[2].id, 'system:trash', 'Trash sorts third');
    assertEqual(sortedName[3].id, 'f:a', 'Folders sort before files');
    assertEqual(sortedName[4].id, 'f:1', 'Natural sort places file2 before file10');
    assertEqual(sortedName[5].id, 'f:2', 'Natural sort places file10 after file2');

    // 5b. Icon Resolver & Storage Snapshot
    assert(isNetworkUri('smb://nas.local/media'), 'isNetworkUri detects smb://');
    assert(!isNetworkUri('file:///home/user'), 'isNetworkUri ignores file://');

    const snapshot = collectStorageSnapshot();
    assert(snapshot.localDrives.length >= 1, 'collectStorageSnapshot finds at least root drive');
    assertEqual(snapshot.localDrives[0].path, '/', 'Root drive is first');
    assert(snapshot.localDrives[0].space && snapshot.localDrives[0].space.totalBytes > 0, 'Root drive reports valid disk space');
    assert(snapshot.summary.hostname.length > 0, 'Summary includes hostname');

    // Test icon resolver on both direct path and hicolor/{size}/apps/ tree (e.g. third-party app icons)
    const tmpIconRoot = GLib.dir_make_tmp('desktop-icons-win-hicolor-XXXXXX');
    const tmpIconDir = GLib.build_filenamev([tmpIconRoot, '256x256', 'apps']);
    GLib.mkdir_with_parents(tmpIconDir, 0o755);
    const tmpAppPng = GLib.build_filenamev([tmpIconDir, 'example_app_icon.png']);
    GLib.file_set_contents(tmpAppPng, 'dummy');
    try {
        assertEqual(findIconFileOnDisk(tmpAppPng), tmpAppPng, 'findIconFileOnDisk resolves direct path');
        assertEqual(
            findIconFileOnDisk('example_app_icon', [tmpIconRoot]),
            tmpAppPng,
            'findIconFileOnDisk resolves hicolor app icon without icon-theme.cache'
        );
        const resolved = resolveGIcon(tmpAppPng);
        assert(resolved instanceof Gio.FileIcon, 'resolveGIcon returns Gio.FileIcon for direct path');
    } finally {
        await deleteRecursive(Gio.File.new_for_path(tmpIconRoot));
    }

    const sortedSizeDesc = sortDesktopItems([file1, file2], {sortBy: SORT_BY.SIZE, sortOrder: SORT_ORDER.DESCENDING, foldersFirst: true});
    assertEqual(sortedSizeDesc[0].id, 'f:1', 'Size descending sorts largest first');

    // 6. GSettings Schema validation
    const schemaDir = GLib.build_filenamev([GLib.get_current_dir(), 'schemas']);
    const schemaSource = Gio.SettingsSchemaSource.new_from_directory(schemaDir, null, false);
    const schema = schemaSource.lookup('org.gnome.shell.extensions.desktop-icons-win', true);
    assert(schema !== null, 'GSettings schema compiles and loads');
    for (const key of [
        'show-desktop-icons', 'icon-size-preset', 'custom-icon-size',
        'auto-arrange', 'align-to-grid', 'sort-by', 'sort-order',
        'start-corner', 'fill-direction', 'multi-monitor-mode',
        'show-computer', 'show-home', 'show-trash', 'show-volumes', 'single-click-open',
    ]) {
        assert(schema.has_key(key), `GSettings schema has key "${key}"`);
    }

    // 7. PositionStore & real Async File Operations inside temporary sandbox dir
    const tmpBase = GLib.dir_make_tmp('desktop-icons-win-test-XXXXXX');
    const tmpDirFile = Gio.File.new_for_path(tmpBase);

    try {
        // PositionStore persistence test
        const storeDir = GLib.build_filenamev([tmpBase, 'store']);
        const store1 = new PositionStore(storeDir);
        store1.set('file:notes.txt', {monitor: 0, col: 3, row: 4});
        store1.rename('file:notes.txt', 'file:readme.txt');
        store1.saveNow();
        store1.destroy();

        const store2 = new PositionStore(storeDir);
        const reloaded = store2.get('file:readme.txt');
        assert(reloaded !== null && reloaded.col === 3 && reloaded.row === 4, 'PositionStore persists renamed coordinates');
        store2.destroy();

        // Real file ops
        const workDir = await createFolder(tmpDirFile, 'work');
        assert(workDir.query_exists(null), 'createFolder creates folder');

        const doc = await createEmptyFile(workDir, 'hello.txt', 'Hello GNOME!');
        assert(doc.query_exists(null), 'createEmptyFile creates file');

        const unique = resolveUniqueChildFile(workDir, 'hello.txt', false);
        assert(unique.get_basename() !== 'hello.txt' && unique.get_basename().endsWith('.txt'), 'resolveUniqueChildFile generates collision-free name');

        const copiedDir = workDir.get_child('sub');
        await createFolder(workDir, 'sub');
        await createEmptyFile(copiedDir, 'inner.txt', 'inner');
        const copiedDir2 = workDir.get_child('sub-copy');
        await copyRecursive(copiedDir, copiedDir2);
        assert(copiedDir2.get_child('inner.txt').query_exists(null), 'copyRecursive copies directory tree');

        const movedDir = workDir.get_child('sub-moved');
        await moveRecursive(copiedDir2, movedDir);
        assert(movedDir.get_child('inner.txt').query_exists(null) && !copiedDir2.query_exists(null), 'moveRecursive moves directory tree');

        const itemObj = new DesktopItem({
            id: 'file:hello.txt',
            kind: ITEM_KIND.FILE,
            file: doc,
            path: doc.get_path(),
            fileName: 'hello.txt',
        });
        await setExecutable(doc, true);
        const linkFile = await createSymlink(itemObj, workDir);
        assert(linkFile && linkFile.query_exists(null), 'createSymlink creates link');

        const renamed = await renameItem(itemObj, 'renamed.txt');
        assertEqual(renamed.get_basename(), 'renamed.txt', 'renameItem renames file');

        const urlFile = await createUrlShortcut(workDir, 'Example', 'example.com');
        assert(urlFile.query_exists(null), 'createUrlShortcut creates .desktop file');

        // Real .desktop parsing test (both Link and Application entries)
        const urlInfo = urlFile.query_info(FILE_QUERY_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, null);
        const parsedUrlItem = DesktopItem.fromFileInfo(urlFile, urlInfo);
        assert(parsedUrlItem.isDesktopFile, 'fromFileInfo recognizes URL .desktop file');
        assertEqual(parsedUrlItem.desktopUrl, 'https://example.com', 'fromFileInfo parses URL from Link .desktop');
        assertEqual(parsedUrlItem.rawDisplayName, 'Example', 'fromFileInfo parses Name from Link .desktop');

        const appDesktopFile = await createEmptyFile(workDir, 'ExampleApp.desktop', [
            '[Desktop Entry]',
            'Name=Example Application',
            'Exec=true',
            'Icon=example_app_icon',
            'Terminal=false',
            'Type=Application',
            '',
        ].join('\n'));
        await setExecutable(appDesktopFile, true);
        const appInfo = appDesktopFile.query_info(FILE_QUERY_ATTRIBUTES, Gio.FileQueryInfoFlags.NONE, null);
        const parsedAppItem = DesktopItem.fromFileInfo(appDesktopFile, appInfo);
        assert(parsedAppItem.isDesktopFile && parsedAppItem.isTrustedLauncher, 'fromFileInfo recognizes trusted Application .desktop');
        assertEqual(parsedAppItem.rawDisplayName, 'Example Application', 'fromFileInfo parses Application Name');
        assert(parsedAppItem.desktopAppInfo !== null, 'fromFileInfo loads DesktopAppInfo for Application');
        assert(parsedAppItem.gicon !== null && !parsedAppItem.gicon.to_string().includes('application-x-desktop'), 'fromFileInfo resolves Application icon instead of generic desktop icon');

        // Zip & Extract test (when zip/unzip installed)
        if (GLib.find_program_in_path('zip') && GLib.find_program_in_path('unzip')) {
            const renamedItem = new DesktopItem({
                id: 'file:renamed.txt',
                kind: ITEM_KIND.FILE,
                file: renamed,
                path: renamed.get_path(),
                fileName: 'renamed.txt',
            });
            const zipFile = await compressItemsToZip([renamedItem], workDir);
            assert(zipFile && zipFile.query_exists(null), 'compressItemsToZip creates archive');

            const zipItem = new DesktopItem({
                id: `file:${zipFile.get_basename()}`,
                kind: ITEM_KIND.FILE,
                file: zipFile,
                path: zipFile.get_path(),
                fileName: zipFile.get_basename(),
            });
            const extractedDir = await extractArchiveHere(zipItem, workDir);
            assert(extractedDir && extractedDir.get_child('renamed.txt').query_exists(null), 'extractArchiveHere extracts archive');
        }
    } finally {
        await deleteRecursive(tmpDirFile);
    }

    console.log(`ALL TESTS PASSED! (${passed} assertions passed, ${failed} failed)`);
}

const loop = new GLib.MainLoop(null, false);
let exitCode = 0;

runTests()
    .catch(e => {
        console.error(e);
        exitCode = 1;
    })
    .finally(() => {
        loop.quit();
    });

loop.run();
if (exitCode !== 0)
    imports.system.exit(exitCode);
