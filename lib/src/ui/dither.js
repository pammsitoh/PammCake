/**
 * dither.js — motor de dithering ordenado (Bayer 8×8).
 *
 * Trabajamos con "píxeles": una grilla de filas donde cada celda es [r,g,b]
 * o null (transparente). Cada carácter de la terminal muestra 2 píxeles
 * verticales usando medios bloques (▀ ▄), así los píxeles quedan cuadrados.
 */

const { colorEnabled, fgCode, bgCode, mix, hex, RESET } = require("./term");

// Matriz de Bayer 8×8 generada recursivamente, normalizada a [0, 1).
const BAYER = (() => {
    let m = [[0]];
    for (let size = 1; size < 8; size *= 2) {
        const next = [];
        for (let y = 0; y < size * 2; y++) {
            next.push([]);
            for (let x = 0; x < size * 2; x++) {
                const base = m[y % size][x % size] * 4;
                const q = (y < size ? 0 : 2) + (x < size ? 0 : 1);
                next[y].push(base + [0, 2, 3, 1][q]);
            }
        }
        m = next;
    }
    return m.map((row) => row.map((v) => (v + 0.5) / 64));
})();

/** Umbral de Bayer para el píxel (x, y), en [0, 1). */
const bayer = (x, y) => BAYER[((y % 8) + 8) % 8][((x % 8) + 8) % 8];

/**
 * Dithering ordenado de un valor continuo `v` ∈ [0,1] sobre una rampa de
 * `n` niveles. Devuelve el índice del nivel para ese píxel.
 */
function quantize(v, n, x, y) {
    const s = Math.max(0, Math.min(1, v)) * (n - 1);
    const i = Math.floor(s + bayer(x, y));
    return Math.max(0, Math.min(n - 1, i));
}

/**
 * Elige un color de una rampa (lista de [r,g,b] o null) con dithering.
 */
function pick(ramp, v, x, y) {
    return ramp[quantize(v, ramp.length, x, y)];
}

/** Convierte una lista de "#hex" | null en una rampa de [r,g,b] | null. */
const ramp = (...colors) => colors.map((c) => (c == null ? null : hex(c)));

/**
 * Renderiza una grilla de píxeles a líneas de texto con medios bloques.
 * @param {Array<Array<number[]|null>>} grid
 * @returns {string[]}
 */
function renderPixels(grid) {
    const lines = [];
    const w = Math.max(...grid.map((r) => r.length));
    for (let y = 0; y < grid.length; y += 2) {
        const top = grid[y] || [];
        const bot = grid[y + 1] || [];
        let line = "";
        let last = "";
        for (let x = 0; x < w; x++) {
            const t = top[x] || null;
            const b = bot[x] || null;
            let code, ch;
            if (!t && !b) { code = RESET; ch = " "; }
            else if (t && !b) { code = RESET + fgCode(t); ch = "▀"; }
            else if (!t && b) { code = RESET + fgCode(b); ch = "▄"; }
            else if (same(t, b)) { code = RESET + fgCode(t); ch = "█"; }
            else { code = fgCode(t) + bgCode(b); ch = "▀"; }
            if (!colorEnabled) { line += ch; continue; }
            if (code !== last) { line += code; last = code; }
            line += ch;
        }
        lines.push(colorEnabled ? line + RESET : line);
    }
    return lines;
}

const same = (a, b) => a[0] === b[0] && a[1] === b[1] && a[2] === b[2];

/** Crea una grilla vacía (transparente) de w×h píxeles. */
const canvas = (w, h) => Array.from({ length: h }, () => new Array(w).fill(null));

// Rampa de densidad clásica para dithering con caracteres.
const SHADES = [" ", "░", "▒", "▓", "█"];

/**
 * Regla horizontal que se disuelve: █▓▒░ con degradado de color.
 * `dir` = "out" (lleno → vacío), "in" (vacío → lleno) o "both" (vacío → lleno → vacío).
 */
function rule(width, colors, dir = "out") {
    const rgbs = colors.map((c) => hex(c));
    let out = "";
    for (let x = 0; x < width; x++) {
        const p = width <= 1 ? 0 : x / (width - 1);
        let v;
        if (dir === "out") v = 1 - p;
        else if (dir === "in") v = p;
        else v = 1 - Math.abs(p * 2 - 1);
        const shade = SHADES[quantize(Math.pow(v, 0.8), SHADES.length, x, 3)];
        const k = p * (rgbs.length - 1);
        const i = Math.min(Math.floor(k), rgbs.length - 2);
        const c = rgbs.length > 1 ? mix(rgbs[i], rgbs[i + 1], k - i) : rgbs[0];
        out += colorEnabled ? fgCode(c) + shade : shade;
    }
    return colorEnabled ? out + RESET : out;
}

module.exports = { BAYER, bayer, quantize, pick, ramp, renderPixels, canvas, rule, SHADES };
