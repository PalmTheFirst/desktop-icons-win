// Async image thumbnail loader returning St.ImageContent with LRU cache.
import Cogl from 'gi://Cogl';
import GdkPixbuf from 'gi://GdkPixbuf';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import St from 'gi://St';

const MAX_CACHE_ENTRIES = 160;
const MAX_IMAGE_FILE_BYTES = 25 * 1024 * 1024; // 25 MB safeguard

function readFileAsync(file, cancellable) {
    return new Promise((resolve, reject) => {
        file.read_async(GLib.PRIORITY_LOW, cancellable, (obj, res) => {
            try {
                resolve(obj.read_finish(res));
            } catch (e) {
                reject(e);
            }
        });
    });
}

function loadPixbufFromStreamAtScaleAsync(stream, width, height, cancellable) {
    return new Promise((resolve, reject) => {
        GdkPixbuf.Pixbuf.new_from_stream_at_scale_async(
            stream,
            width,
            height,
            true,
            cancellable,
            (_obj, res) => {
                try {
                    resolve(GdkPixbuf.Pixbuf.new_from_stream_finish(res));
                } catch (e) {
                    reject(e);
                }
            }
        );
    });
}

export class Thumbnailer {
    constructor() {
        this._cache = new Map(); // cacheKey -> { content, width, height }
        this._inFlight = new Map(); // cacheKey -> Promise
        this._cancellable = new Gio.Cancellable();
        this._destroyed = false;
    }

    _makeKey(path, mtime, targetPx) {
        return `${path}|${mtime}|${targetPx}`;
    }

    invalidatePath(path) {
        for (const key of [...this._cache.keys()]) {
            if (key.startsWith(`${path}|`))
                this._cache.delete(key);
        }
    }

    clear() {
        this._cache.clear();
    }

    destroy() {
        this._destroyed = true;
        this._cancellable.cancel();
        this._cache.clear();
        this._inFlight.clear();
    }

    async loadThumbnail(item, targetSize) {
        if (this._destroyed || !item || !item.isThumbnailable || !item.path)
            return null;
        if (item.size > MAX_IMAGE_FILE_BYTES)
            return null;

        const scaleFactor = St.ThemeContext.get_for_stage(global.stage).scale_factor || 1;
        const pixelSize = Math.round(targetSize * scaleFactor);
        const key = this._makeKey(item.path, item.modifiedTime, pixelSize);

        if (this._cache.has(key)) {
            const cached = this._cache.get(key);
            // LRU touch
            this._cache.delete(key);
            this._cache.set(key, cached);
            return cached;
        }

        if (this._inFlight.has(key))
            return this._inFlight.get(key);

        const promise = this._generateThumbnail(item.file, pixelSize, scaleFactor, key);
        this._inFlight.set(key, promise);
        try {
            return await promise;
        } finally {
            this._inFlight.delete(key);
        }
    }

    async _generateThumbnail(file, pixelSize, scaleFactor, key) {
        let stream = null;
        try {
            stream = await readFileAsync(file, this._cancellable);
            let pixbuf = await loadPixbufFromStreamAtScaleAsync(stream, pixelSize, pixelSize, this._cancellable);
            if (!pixbuf || this._destroyed)
                return null;

            // Respect EXIF orientation if present
            try {
                const oriented = pixbuf.apply_embedded_orientation();
                if (oriented)
                    pixbuf = oriented;
            } catch {
                // Ignore orientation failures
            }

            const width = pixbuf.get_width();
            const height = pixbuf.get_height();
            if (width <= 0 || height <= 0)
                return null;

            const coglContext = global.stage.context.get_backend().get_cogl_context();
            const pixelBytes = pixbuf.read_pixel_bytes();
            const hasAlpha = pixbuf.get_has_alpha();
            const format = hasAlpha ? Cogl.PixelFormat.RGBA_8888 : Cogl.PixelFormat.RGB_888;

            const logicalW = Math.max(1, Math.round(width / scaleFactor));
            const logicalH = Math.max(1, Math.round(height / scaleFactor));
            const content = St.ImageContent.new_with_preferred_size(logicalW, logicalH);
            content.set_bytes(
                coglContext,
                pixelBytes,
                format,
                width,
                height,
                pixbuf.get_rowstride()
            );

            const entry = {content, width: logicalW, height: logicalH};
            this._cache.set(key, entry);
            if (this._cache.size > MAX_CACHE_ENTRIES) {
                const oldestKey = this._cache.keys().next().value;
                this._cache.delete(oldestKey);
            }
            return entry;
        } catch {
            return null;
        } finally {
            if (stream) {
                try {
                    stream.close(null);
                } catch {
                    // Ignore close error
                }
            }
        }
    }
}
