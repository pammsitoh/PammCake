/**
 * sprites.js — arte en píxeles generado por código.
 *
 *  - cake():     el pastel isométrico del logo, con glaseado que gotea y cereza.
 *  - wordmark(): "pCake" en una fuente de píxeles propia.
 */

const { hex } = require("./term");

// Ruido determinista: el pastel sale igual cada vez.
const hash = (x, y) => {
    const s = Math.sin(x * 12.9898 + y * 78.233) * 43758.5453;
    return s - Math.floor(s);
};

const C = {
    frost:     hex("#FBF7EF"),
    frostSh:   hex("#E9DFCF"),
    frostDk:   hex("#D4C6AE"),
    cream:     hex("#EBD9AE"),
    cherry:    hex("#E2343F"),
    cherryHi:  hex("#FF7A6E"),
    cherryDk:  hex("#9E1F2B"),
    spongeL:   hex("#C2621F"),
    spongeL2:  hex("#A9511A"),
    spongeR:   hex("#7A3313"),
    spongeR2:  hex("#5E260D"),
    crumb:     hex("#D9843A"),
};

/**
 * Pastel isométrico.
 * @returns {{ w:number, h:number, px:(x:number,y:number)=>number[]|null }}
 */
function cake() {
    const W = 28;          // ancho en píxeles
    const HH = 7;          // media altura de la cara superior (rombo)
    const SIDE = 9;        // alto de las caras laterales
    const cx = W / 2;
    const h = HH * 2 + SIDE + 1;

    const px = (x, y) => {
        if (x < 0 || x >= W || y < 0 || y >= h) return null;
        const fx = x + 0.5, fy = y + 0.5;
        const dx = Math.abs(fx - cx) / cx;
        const dy = Math.abs(fy - HH) / HH;

        // ── Cara superior: glaseado ────────────────────────────────────────
        if (dx + dy <= 1) {
            // Cereza en el centro (rombo isométrico) con brillo
            const cd = Math.abs(fx - cx) / 2 + Math.abs(fy - HH);
            if (cd <= 1.6) {
                if (fy < HH - 0.4 && fx < cx) return C.cherryHi;
                return cd > 1.1 ? C.cherryDk : C.cherry;
            }
            // Motas rojas y crema, como en el logo
            const n = hash(x, y);
            if (dx + dy < 0.8 && n > 0.95) return C.cherry;
            if (n < 0.14) return C.cream;
            // Borde inferior del rombo un poco sombreado
            if (dx + dy > 0.86 && fy > HH) return C.frostSh;
            return C.frost;
        }

        // ── Caras laterales ────────────────────────────────────────────────
        const left = fx < cx;
        const edge = left ? HH + fx / 2 : HH * 2 - (fx - cx) / 2;
        const d = fy - edge;
        if (d > 0 && d <= SIDE) {
            // Glaseado que gotea por los costados
            const drip = 1.2 + Math.floor(hash(x, 99) * 4) * (hash(x + 1, 7) > 0.35 ? 1 : 0.4);
            if (d <= drip) return left ? C.frostSh : C.frostDk;
            const n = hash(x, y + 31);
            if (left) {
                if (n > 0.9) return C.crumb;
                return n < 0.45 ? C.spongeL : C.spongeL2;
            }
            if (n > 0.93) return C.spongeL2;
            return n < 0.5 ? C.spongeR : C.spongeR2;
        }
        return null;
    };

    return { w: W, h, px };
}

// ─── Fuente de píxeles 5×9 (filas 0-6 = cuerpo, 7-8 = descendentes) ─────────

const GLYPHS = {
    p: [
        ".....", ".....",
        "####.", "#...#", "#...#", "#...#", "####.", "#....", "#....",
    ],
    C: [
        ".####", "#....", "#....", "#....", "#....", "#....", ".####", ".....", ".....",
    ],
    a: [
        ".....", ".....",
        ".###.", "....#", ".####", "#...#", ".####", ".....", ".....",
    ],
    k: [
        "#....", "#....", "#..#.", "#.#..", "##...", "#.#..", "#..#.", ".....", ".....",
    ],
    e: [
        ".....", ".....",
        ".###.", "#...#", "#####", "#....", ".####", ".....", ".....",
    ],
};

/**
 * Máscara de un texto en la fuente de píxeles.
 * @param {string} text
 * @param {number} scale  tamaño de cada píxel de la fuente (en píxeles)
 * @returns {{ w:number, h:number, on:(x:number,y:number)=>boolean }}
 */
function wordmark(text = "pCake", scale = 2) {
    const glyphs = [...text].map((ch) => GLYPHS[ch]).filter(Boolean);
    const gw = 5, gh = 9, gap = 1;
    const w = (glyphs.length * (gw + gap) - gap) * scale;
    const h = gh * scale;

    const on = (x, y) => {
        if (x < 0 || y < 0 || x >= w || y >= h) return false;
        const fx = Math.floor(x / scale), fy = Math.floor(y / scale);
        const gi = Math.floor(fx / (gw + gap));
        const lx = fx % (gw + gap);
        if (lx >= gw || !glyphs[gi]) return false;
        return glyphs[gi][fy][lx] === "#";
    };

    return { w, h, on };
}

module.exports = { cake, wordmark, hash };
