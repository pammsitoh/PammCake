/**
 * term.js — capacidades de la terminal y helpers de color truecolor.
 *
 * Todo el UI de PCake pasa por aquí para respetar:
 *   - NO_COLOR / FORCE_COLOR
 *   - stdout que no es TTY (pipes, CI) → sin color ni animaciones
 *   - PCAKE_NO_ANIM=1 o --no-anim → sin animaciones
 */

const ESC = "\x1b[";

const isTTY = !!process.stdout.isTTY;
const noColor = "NO_COLOR" in process.env && !process.env.FORCE_COLOR;
const colorEnabled = (isTTY || !!process.env.FORCE_COLOR) && !noColor;

// Truecolor: Windows 10+ (conhost / Windows Terminal) lo soporta; en otros
// sistemas confiamos en COLORTERM. Si no, degradamos a la paleta de 256.
const truecolor =
    process.platform === "win32" ||
    /truecolor|24bit/i.test(process.env.COLORTERM || "") ||
    !!process.env.WT_SESSION;

// PCAKE_FORCE_ANIM=1 fuerza las animaciones sin TTY (útil para depurar el UI)
const animEnabled =
    colorEnabled &&
    (isTTY || !!process.env.PCAKE_FORCE_ANIM) &&
    !process.env.PCAKE_NO_ANIM &&
    !process.env.CI &&
    !process.argv.includes("--no-anim");

const columns = () => process.stdout.columns || Number(process.env.COLUMNS) || 80;

// ─── Color ───────────────────────────────────────────────────────────────────

function hex(h) {
    const n = parseInt(h.replace("#", ""), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
}

function mix(a, b, t) {
    return [
        Math.round(a[0] + (b[0] - a[0]) * t),
        Math.round(a[1] + (b[1] - a[1]) * t),
        Math.round(a[2] + (b[2] - a[2]) * t),
    ];
}

function to256([r, g, b]) {
    if (r === g && g === b) {
        if (r < 8) return 16;
        if (r > 248) return 231;
        return Math.round(((r - 8) / 247) * 24) + 232;
    }
    const q = (v) => Math.round((v / 255) * 5);
    return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

function fgCode(rgb) {
    return truecolor ? `${ESC}38;2;${rgb[0]};${rgb[1]};${rgb[2]}m` : `${ESC}38;5;${to256(rgb)}m`;
}

function bgCode(rgb) {
    return truecolor ? `${ESC}48;2;${rgb[0]};${rgb[1]};${rgb[2]}m` : `${ESC}48;5;${to256(rgb)}m`;
}

const RESET = `${ESC}0m`;

/** Pinta `str` con un color de texto. Acepta "#rrggbb" o [r,g,b]. */
function fg(color, str) {
    if (!colorEnabled) return String(str);
    const rgb = typeof color === "string" ? hex(color) : color;
    return `${fgCode(rgb)}${str}${RESET}`;
}

function bold(str) {
    return colorEnabled ? `${ESC}1m${str}${RESET}` : String(str);
}

function dim(str) {
    return colorEnabled ? `${ESC}2m${str}${RESET}` : String(str);
}

/** Texto con degradado horizontal entre varios colores. */
function gradient(str, stops) {
    if (!colorEnabled) return String(str);
    const chars = [...String(str)];
    const rgbs = stops.map((s) => (typeof s === "string" ? hex(s) : s));
    const n = Math.max(chars.length - 1, 1);
    return (
        chars
            .map((ch, i) => {
                if (ch === " ") return ch;
                const p = (i / n) * (rgbs.length - 1);
                const k = Math.min(Math.floor(p), rgbs.length - 2);
                return fgCode(mix(rgbs[k], rgbs[k + 1], p - k)) + ch;
            })
            .join("") + RESET
    );
}

const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
const strip = (s) => String(s).replace(ANSI_RE, "");
const width = (s) => [...strip(s)].length;

// ─── Cursor ──────────────────────────────────────────────────────────────────

const cursor = {
    hide: () => isTTY && process.stdout.write(`${ESC}?25l`),
    show: () => isTTY && process.stdout.write(`${ESC}?25h`),
    up: (n) => (n > 0 ? `${ESC}${n}A` : ""),
    clearLine: `${ESC}2K\r`,
};

// Si el usuario corta una animación con Ctrl+C, devolvemos el cursor.
let exitHooked = false;
function hookExit() {
    if (exitHooked || !isTTY) return;
    exitHooked = true;
    process.on("exit", () => process.stdout.write(`${RESET}${ESC}?25h`));
    process.on("SIGINT", () => process.exit(130));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

module.exports = {
    isTTY,
    colorEnabled,
    animEnabled,
    truecolor,
    columns,
    hex,
    mix,
    fg,
    fgCode,
    bgCode,
    bold,
    dim,
    gradient,
    strip,
    width,
    cursor,
    hookExit,
    sleep,
    RESET,
};
