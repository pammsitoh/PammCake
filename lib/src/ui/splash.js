/**
 * splash.js — la portada animada de PCake.
 *
 * Composición (inspirada en el logo): banda rosa diagonal, pastel isométrico
 * y el wordmark "pCake". Todo se cuantiza a una rampa de colores con
 * dithering Bayer, aparece con un barrido disuelto y luego lo cruza un brillo.
 */

const T = require("./term");
const D = require("./dither");
const theme = require("./theme");
const { cake, wordmark } = require("./sprites");

const BG_RAMP = D.ramp(null, theme.deep, theme.plum, theme.berry, theme.pink);
const WHITE = T.hex(theme.white);
const TEXT = T.hex(theme.white);
const TEXT_SH = T.hex(theme.berry);
const GLOW = T.hex("#FFE3E8");

/** Elige la composición según el ancho de la terminal. */
function layout(cols) {
    if (cols >= 108) {
        return { W: 104, H: 26, cake: { x: 6, y: 1 }, text: { x: 39, y: 4, scale: 2 }, band: [17, 95] };
    }
    if (cols >= 76) {
        return { W: 72, H: 26, cake: { x: 4, y: 1 }, text: { x: 36, y: 9, scale: 1 }, band: [14, 64] };
    }
    return { W: Math.max(36, Math.min(cols - 4, 44)), H: 14, cake: null, text: { x: 6, y: 2, scale: 1 }, band: [0, 34] };
}

function build(cols) {
    const L = layout(cols);
    const ck = L.cake ? cake() : null;
    const wm = wordmark("pCake", L.text.scale);

    const cakeAt = (x, y) => (ck ? ck.px(x - L.cake.x, y - L.cake.y) : null);
    const textAt = (x, y) => wm.on(x - L.text.x, y - L.text.y);
    const sh = Math.max(1, Math.round(L.text.scale / 2));

    // Intensidad de la banda rosa (0..1) en cada píxel.
    const bandV = (x, y) => {
        const u = x - y * 0.45;
        const [a, b] = L.band;
        let v;
        if (u >= a && u <= b) {
            const dIn = Math.min(u - a, b - u);
            v = Math.min(1, 0.62 + dIn * 0.12);
        } else {
            const dOut = u < a ? a - u : u - b;
            v = 0.55 * Math.max(0, 1 - dOut / 9);
        }
        // Línea fina a la derecha, como en el logo
        const s = u - (b + 5);
        if (s >= 0 && s <= 2.2) v = Math.max(v, 0.9);
        // Sombra suave del pastel hacia abajo-izquierda (como en el logo)
        if (ck && !cakeAt(x, y)) {
            if (cakeAt(x + 2, y - 1)) v -= 0.35;
            else if (cakeAt(x + 4, y - 2)) v -= 0.18;
        }
        return v;
    };

    // Pila de capas por píxel, de abajo hacia arriba: [color, capa]
    const layers = [];
    for (let y = 0; y < L.H; y++) {
        const row = [];
        for (let x = 0; x < L.W; x++) {
            const stack = [];
            const bg = D.pick(BG_RAMP, bandV(x, y), x, y);
            if (bg) stack.push([bg, 1]);
            const k = cakeAt(x, y);
            if (k) stack.push([k, 2]);
            if (textAt(x, y)) stack.push([TEXT, 3]);
            else if (textAt(x - sh, y - sh)) stack.push([TEXT_SH, 3]);
            row.push(stack);
        }
        layers.push(row);
    }
    return { L, layers };
}

const DELAY = [0, 0, 0.12, 0.26];
const clamp01 = (v) => Math.max(0, Math.min(1, v));

/**
 * Renderiza un fotograma.
 * @param {number} t       progreso del barrido de aparición (0..1)
 * @param {number|null} s  posición del brillo, o null
 */
function frame({ L, layers }, t, s) {
    const grid = D.canvas(L.W, L.H);
    for (let y = 0; y < L.H; y++) {
        for (let x = 0; x < L.W; x++) {
            const a = 0.55 * (x / L.W) + 0.45 * D.bayer(x, y);
            // La capa visible más alta: si el texto aún no aparece, se ve la banda
            let c = null;
            const stack = layers[y][x];
            for (let i = stack.length - 1; i >= 0; i--) {
                const p = clamp01((t - DELAY[stack[i][1]]) / 0.7);
                if (p < a) continue;
                c = p - a < 0.07 ? T.mix(stack[i][0], GLOW, 0.7) : stack[i][0];
                break;
            }
            if (!c) continue;
            if (s != null) {
                const d = x + y * 0.5 - s;
                if (d >= 0 && d < 9) {
                    const amt = (1 - d / 9) * 0.85;
                    if (D.bayer(x, y) < amt) c = T.mix(c, WHITE, 0.55);
                }
            }
            grid[y][x] = c;
        }
    }
    return D.renderPixels(grid);
}

function tagline() {
    const pkg = require("../../../package.json");
    const sep = T.fg(theme.faint, "  ·  ");
    return (
        T.gradient("Minecraft Bedrock Addon CLI", [theme.white, theme.pink]) +
        sep + T.fg(theme.pink, `v${pkg.version}`) +
        sep + T.fg(theme.muted, `by ${pkg.author}`)
    );
}

/**
 * Muestra la portada. Animada si la terminal lo permite.
 * @param {{ animate?: boolean }} [opts]
 */
async function splash(opts = {}) {
    const indent = "  ";
    if (!T.colorEnabled) {
        console.log(`\n${indent}pCake — Minecraft Bedrock Addon CLI\n`);
        return;
    }

    const scene = build(T.columns());
    const animate = opts.animate !== false && T.animEnabled;
    const write = (lines) => lines.map((l) => indent + l).join("\n");

    process.stdout.write("\n");
    if (!animate) {
        console.log(write(frame(scene, 2, null)));
    } else {
        T.hookExit();
        T.cursor.hide();
        const rows = Math.ceil(scene.L.H / 2);
        let first = true;
        const draw = (t, s) => {
            const out = write(frame(scene, t, s).map((l) => T.cursor.clearLine + l));
            // Sincronizado (si la terminal lo soporta) para evitar parpadeo
            process.stdout.write(`\x1b[?2026h${first ? "" : T.cursor.up(rows - 1) + "\r"}${out}\x1b[?2026l`);
            first = false;
        };
        const REVEAL = 26, SHINE = 24;
        for (let i = 0; i <= REVEAL; i++) {
            draw((i / REVEAL) * 1.45, null);
            await T.sleep(26);
        }
        for (let i = 0; i <= SHINE; i++) {
            draw(2, -8 + (i / SHINE) * (scene.L.W + 24));
            await T.sleep(24);
        }
        draw(2, null);
        process.stdout.write("\n");
        T.cursor.show();
    }

    console.log(`\n${indent}${tagline()}\n`);
}

module.exports = { splash, _scene: { build, frame } };
