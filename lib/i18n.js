// Localization helper (English default, gettext-ready wrapper).

export function _(str) {
    return str;
}

export function format(str, ...args) {
    let i = 0;
    return _(str).replace(/%[sd]/g, () => (i < args.length ? String(args[i++]) : ''));
}
