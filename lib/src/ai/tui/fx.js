/**
 * fx.js — efectos animados de la interfaz de `pcake ai`.
 *
 * Todo trabaja sobre texto con ANSI y tiempo en segundos (t):
 *   decodeLine   el texto aparece/desaparece con dithering Bayer (░▒▓ → letra)
 *   shimmer      degradado que corre por un texto
 *   flowRule     regla de dithering que fluye (cuando el agente trabaja)
 *   sparkline    ▁▂▃▅▇ con degradado
 *   starfield    estrellas de dithering que titilan
 *   wordmarkArt  logo pCake con entrada en dithering y un brillo que lo barre
 */

const T = require("../../ui/term");
const theme = require("../../ui/theme");
const D = require("../../ui/dither");
const { wordmark } = require("../../ui/sprites");
const { tokens } = require("./text");

const SH = D.SHADES; // " ░▒▓█"
const rgb = (h) => T.hex(h);

/** Muestra una rampa de colores [r,g,b] en v ∈ [0,1]. */
function sample(stops, v) {
    const k = Math.max(0, Math.min(1, v)) * (stops.length - 1);
    const i = Math.min(Math.floor(k), stops.length - 2);
    return stops.length > 1 ? T.mix(stops[i], stops[i + 1], k - i) : stops[0];
}

const hash = (x, y) => {
    const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
    return s - Math.floor(s);
};

/**
 * Revela una línea con dithering. e ∈ [0,1]: 0 = vacía, 1 = completa.
 * bias(x) retrasa columnas (para barridos de izquierda a derecha).
 */
function decodeLine(line, e, y = 0, bias = null) {
    if (e >= 1) return line;
    const p = e * 1.85;
    let out = "", x = 0;
    for (const t of tokens(String(line))) {
        if (t.ansi) { out += t.ansi; continue; }
        if (t.ch === " " || t.w === 0) { out += t.ch; x += t.w; continue; }
        const th = D.bayer(x, y) * 0.7 + (bias ? bias(x) : 0);
        const k = (p - th) / 0.35;
        if (k >= 1) out += t.ch;
        else if (k <= 0) out += " ".repeat(t.w);
        else out += SH[1 + Math.min(2, Math.floor(k * 3))].repeat(t.w);
        x += t.w;
    }
    return out;
}

/** Texto plano con un degradado que se mueve. */
function shimmer(str, t, stops, { speed = 4, spread = 0.35 } = {}) {
    if (!T.colorEnabled) return String(str);
    const rs = stops.map((s) => (typeof s === "string" ? rgb(s) : s));
    let out = "", i = 0;
    for (const ch of String(str)) {
        const v = 0.5 + 0.5 * Math.sin(i * spread - t * speed);
        out += T.fgCode(sample(rs, v)) + ch;
        i++;
    }
    return out + T.RESET;
}

const FLOW = [theme.white, theme.pink, theme.rose, theme.berry, theme.plum, theme.deep].map(rgb);

/** Regla de dithering que fluye; energy 0..1. */
function flowRule(w, t, energy = 1) {
    let out = "";
    const frame = Math.floor(t * 12);
    for (let x = 0; x < w; x++) {
        const fade = Math.pow(1 - x / Math.max(1, w - 1), 0.7);
        const wave = 0.5 + 0.5 * Math.sin(x * 0.11 - t * 5.5) * Math.cos(x * 0.043 + t * 1.7);
        const pulse = Math.exp(-Math.pow(((x - ((t * 60) % (w + 40))) + 20) / 9, 2));
        const v = Math.min(1, fade * (0.35 + 0.65 * wave * energy) + pulse * 0.8 * energy);
        const ch = SH[D.quantize(v, SH.length, x, frame)];
        out += T.colorEnabled ? T.fgCode(sample(FLOW, 1 - v)) + ch : ch;
    }
    return T.colorEnabled ? out + T.RESET : out;
}

const BARS = "▁▂▃▄▅▆▇█";
const SPARK = [theme.plum, theme.berry, theme.rose, theme.pink].map(rgb);

function sparkline(values, w) {
    const vals = values.slice(-w);
    if (!vals.length) return "";
    const max = Math.max(...vals, 1);
    const min = Math.min(...vals) * 0.7;
    let out = "";
    for (const v of vals) {
        const k = max > min ? (v - min) / (max - min) : 0.5;
        out += (T.colorEnabled ? T.fgCode(sample(SPARK, k)) : "") + BARS[Math.min(7, Math.floor(k * 7.999))];
    }
    return T.colorEnabled ? out + T.RESET : out;
}

const STAR = [theme.deep, theme.plum, theme.berry, theme.rose].map(rgb);

/** Una fila de estrellas que titilan (para el fondo de la bienvenida). */
function starfield(w, y, t) {
    let out = "";
    for (let x = 0; x < w; x++) {
        const h = hash(x, y);
        if (h > 0.022) { out += " "; continue; }
        const tw = 0.5 + 0.5 * Math.sin(t * (0.8 + h * 40) + h * 300);
        const ch = tw > 0.85 ? "+" : tw > 0.55 ? "·" : tw > 0.3 ? "░" : " ";
        out += T.colorEnabled ? T.fgCode(sample(STAR, tw)) + ch + T.RESET : ch;
    }
    return out;
}

const LOGO = [theme.white, theme.pink, theme.rose, theme.berry, theme.plum].map(rgb);

/**
 * Logo pCake animado. intro ∈ [0,1] (entrada), t para el brillo.
 */
function wordmarkArt(scale, t, intro = 1) {
    const wm = wordmark("pCake", scale);
    const grid = D.canvas(wm.w, wm.h);
    const period = 4.2;
    const pos = ((t % period) / period) * (wm.w + wm.h + 30) - 15;
    for (let y = 0; y < wm.h; y++) {
        for (let x = 0; x < wm.w; x++) {
            if (!wm.on(x, y)) continue;
            // entrada: los píxeles aparecen con umbral de Bayer + barrido diagonal
            if (intro < 1 && D.bayer(x, y) * 0.6 + (x + y) / (wm.w + wm.h) * 0.6 > intro * 1.25) continue;
            const base = 0.25 + (y / (wm.h - 1)) * 0.6 + (x / wm.w) * 0.12;
            const light = Math.exp(-Math.pow(x + y * 0.6 - pos, 2) / (10 * scale));
            grid[y][x] = LOGO[D.quantize(base - light * 0.75, LOGO.length, x, y)];
        }
    }
    return D.renderPixels(grid);
}

/** Color que respira entre dos tonos. */
function breathe(a, b, t, speed = 2) {
    return T.mix(rgb(a), rgb(b), 0.5 + 0.5 * Math.sin(t * speed));
}

module.exports = { decodeLine, shimmer, flowRule, sparkline, starfield, wordmarkArt, breathe, sample, hash };
