/**
 * fx.js — efectos de texto para líneas compactas.
 *
 * Una línea se describe como segmentos [texto, color, bold?] y se puede:
 *   - pintar tal cual          → paint(segs)
 *   - "decodificar" con dither → await reveal(segs)
 *       cada carácter pasa por  ░ → ▒ → ▓ → letra,  de izquierda a derecha
 */

const T = require("./term");
const D = require("./dither");
const theme = require("./theme");

const IND = "  ";

/** Segmentos → celdas [{ ch, rgb, bold }]. */
function cells(segs) {
    const out = [];
    for (const s of segs) {
        if (!s) continue;
        const [text, color, bold] = s;
        const rgb = color ? (typeof color === "string" ? T.hex(color) : color) : null;
        for (const ch of String(text)) out.push({ ch, rgb, bold: !!bold });
    }
    return out;
}

/** Celdas → string con códigos de color (agrupando colores iguales). */
function draw(cs) {
    if (!T.colorEnabled) return cs.map((c) => c.ch).join("");
    let out = "", last = "";
    for (const c of cs) {
        const code = T.RESET + (c.bold ? "\x1b[1m" : "") + (c.rgb ? T.fgCode(c.rgb) : "");
        if (code !== last) { out += code; last = code; }
        out += c.ch;
    }
    return out + T.RESET;
}

const paint = (segs) => draw(cells(segs));

const GLYPH = ["░", "▒", "▓"];
const PINK = T.hex(theme.pink);
const WHITE = T.hex(theme.white);

/**
 * Fotograma de la decodificación: p ∈ 0..1.6 (más allá de ~1.3 todo es texto).
 */
function decodeFrame(cs, p) {
    const n = Math.max(cs.length, 1);
    return cs.map((c, i) => {
        if (c.ch === " ") return c;
        const a = 0.6 * (i / n) + 0.4 * D.bayer(i, 1);
        const stage = Math.floor(((p - a) / 0.3) * 4);
        if (stage <= 0) return { ch: " ", rgb: null };
        if (stage >= 4) return c;
        return { ch: GLYPH[stage - 1], rgb: T.mix(PINK, WHITE, stage / 3) };
    });
}

/** Imprime una línea decodificándola con dither (o directa si no hay animación). */
async function reveal(segs, { indent = IND, ms = 280 } = {}) {
    const cs = cells(segs);
    if (!T.animEnabled) {
        console.log(indent + draw(cs));
        return;
    }
    T.hookExit();
    T.cursor.hide();
    const frames = Math.max(6, Math.round(ms / 22));
    for (let f = 0; f <= frames; f++) {
        process.stdout.write(T.cursor.clearLine + indent + draw(decodeFrame(cs, (f / frames) * 1.35)));
        await T.sleep(22);
    }
    process.stdout.write(T.cursor.clearLine + indent + draw(cs) + "\n");
    T.cursor.show();
}

/** Recorta una línea con ANSI al ancho de la terminal. */
function clip(line, max = T.columns() - 1) {
    if (T.width(line) <= max) return line;
    let out = "", w = 0;
    for (const part of line.split(/(\x1b\[[0-9;?]*[A-Za-z])/)) {
        if (part.startsWith("\x1b[")) { out += part; continue; }
        for (const ch of part) {
            if (w >= max - 1) return out + "…" + T.RESET;
            out += ch; w++;
        }
    }
    return out;
}

/** Formatea milisegundos: 840ms · 1.24s */
const elapsed = (ms) => (ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`);

module.exports = { cells, draw, paint, reveal, decodeFrame, clip, elapsed, IND };
