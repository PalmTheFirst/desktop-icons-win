#!/usr/bin/env bash
set -euo pipefail

UUID="desktop-icons-win@gnome-extensions.org"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_BASE="${HOME}/.local/share/gnome-shell/extensions"
DEST_DIR="${EXT_BASE}/${UUID}"

echo "==> Compiling GSettings schema..."
glib-compile-schemas "${SCRIPT_DIR}/schemas"

mkdir -p "${EXT_BASE}"

if [[ "${1:-}" == "--dev" ]]; then
    echo "==> Symlinking for development: ${DEST_DIR} -> ${SCRIPT_DIR}"
    rm -rf "${DEST_DIR}"
    ln -s "${SCRIPT_DIR}" "${DEST_DIR}"
else
    echo "==> Installing extension to: ${DEST_DIR}"
    rm -rf "${DEST_DIR}"
    mkdir -p "${DEST_DIR}/lib" "${DEST_DIR}/schemas"
    cp "${SCRIPT_DIR}/metadata.json" "${DEST_DIR}/"
    cp "${SCRIPT_DIR}/extension.js" "${DEST_DIR}/"
    cp "${SCRIPT_DIR}/prefs.js" "${DEST_DIR}/"
    cp "${SCRIPT_DIR}/this-pc.js" "${DEST_DIR}/"
    chmod +x "${DEST_DIR}/this-pc.js"
    cp "${SCRIPT_DIR}/stylesheet.css" "${DEST_DIR}/"
    cp "${SCRIPT_DIR}/lib/"*.js "${DEST_DIR}/lib/"
    cp "${SCRIPT_DIR}/schemas/"*.gschema.xml "${DEST_DIR}/schemas/"
    glib-compile-schemas "${DEST_DIR}/schemas"
fi

echo ""
echo "Installation complete!"
echo ""
echo "Next steps:"
echo "  1. On Wayland, log out and log back in so GNOME Shell detects the extension."
echo "     (On X11, press Alt+F2, type 'r', and press Enter.)"
echo "  2. Enable the extension:"
echo "       gnome-extensions enable ${UUID}"
echo "  3. Open settings via right-click on the desktop or:"
echo "       gnome-extensions prefs ${UUID}"
