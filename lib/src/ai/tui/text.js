/**
 * text.js — texto con colores ANSI para la interfaz:
 * ancho visible (emojis y CJK ocupan 2), cortar, rellenar, recortar por columnas
 * y ajustar líneas (word wrap) conservando los estilos.
 */

const ANSI = /\x1b\[[0-9;?]*[A-Za-z]/y;
const RESET = "\x1b[0m";

function charWidth(cp) {
    if (cp < 32 || (cp >= 0x7f && cp < 0xa0)) return 0;
    if ((cp >= 0x300 && cp <= 0x36f) || (cp >= 0x200b && cp <= 0x200f) || cp === 0xfe0f || cp === 0xfe0e) return 0;
    if (
        (cp >= 0x1100 && cp <= 0x115f) || (cp >= 0x2e80 && cp <= 0xa4cf && cp !== 0x303f) ||
        (cp >= 0xac00 && cp <= 0xd7a3) || (cp >= 0xf900 && cp <= 0xfaff) || (cp >= 0xfe30 && cp <= 0xfe4f) ||
        (cp >= 0xff00 && cp <= 0xff60) || (cp >= 0xffe0 && cp <= 0xffe6) ||
        (cp >= 0x1f300 && cp <= 0x1f64f) || (cp >= 0x1f680 && cp <= 0x1f6ff) || (cp >= 0x1f900 && cp <= 0x1faff) ||
        (cp >= 0x20000 && cp <= 0x3fffd)
    ) return 2;
    return 1;
}

/** Recorre un string devolviendo tokens { ansi } o { ch, w }. */
function* tokens(str) {
    let i = 0;
    while (i < str.length) {
        if (str[i] === "\x1b") {
            ANSI.lastIndex = i;
            const m = ANSI.exec(str);
            if (m) { yield { ansi: m[0] }; i += m[0].length; continue; }
        }
        const cp = str.codePointAt(i);
        const ch = String.fromCodePoint(cp);
        yield { ch, w: charWidth(cp) };
        i += ch.length;
    }
}

function width(str) {
    let w = 0;
    for (const t of tokens(String(str))) if (t.ch) w += t.w;
    return w;
}

/**
 * Recorta por columnas visibles [start, end), conservando el estilo activo.
 */
function slice(str, start, end = Infinity) {
    let col = 0, out = "", active = "";
    let started = start <= 0;
    if (started) out = "";
    for (const t of tokens(String(str))) {
        if (t.ansi) {
            if (t.ansi === RESET || t.ansi === "\x1b[0m") active = ""; else if (t.ansi.endsWith("m")) active += t.ansi;
            if (started) out += t.ansi;
            continue;
        }
        if (col >= end) break;
        if (!started && col >= start) { started = true; out += active; }
        if (started) {
            if (col + t.w > end) break;
            out += t.ch;
        }
        col += t.w;
    }
    return out + (active ? RESET : "");
}

/** Ajusta al ancho exacto: corta (con …) o rellena con espacios. */
function fit(str, w, { ellipsis = true } = {}) {
    const cur = width(str);
    if (cur === w) return str;
    if (cur < w) return str + " ".repeat(w - cur);
    if (!ellipsis || w < 2) return slice(str, 0, w);
    const cut = slice(str, 0, w - 1);
    return cut + "…" + " ".repeat(Math.max(0, w - width(cut) - 1));
}

/**
 * Word wrap de texto con estilos. Corta en espacios; las palabras más largas
 * que el ancho se parten. Devuelve líneas con el estilo cerrado en cada una.
 */
function wrap(str, w) {
    if (w <= 0) return [String(str)];
    const out = [];
    for (const raw of String(str).split("\n")) {
        // palabras con sus espacios, conservando ANSI
        const words = raw.match(/(\x1b\[[0-9;?]*[A-Za-z])*[^ ]*( +|$)/g).filter((x) => x !== "");
        let line = "", lw = 0, active = "";
        const trimEnd = (l) => l.replace(/ +((\x1b\[[0-9;?]*[A-Za-z])*)$/, "$1");
        const flush = () => { out.push(trimEnd(line) + (active ? RESET : "")); line = active; lw = 0; };
        for (let word of words) {
            let ww = width(word);
            const trimmedW = width(word.replace(/ +$/, ""));
            if (lw + trimmedW > w && lw > 0) flush();
            while (ww > w) {
                // palabra más larga que la línea: partirla
                const part = slice(word, 0, w - lw);
                line += part; lw += width(part);
                for (const t of tokens(part)) if (t.ansi) active = t.ansi === RESET ? "" : active + t.ansi;
                flush();
                word = slice(word, width(part));
                ww = width(word);
            }
            line += word; lw += ww;
            for (const t of tokens(word)) if (t.ansi) active = t.ansi === RESET ? "" : active + t.ansi;
        }
        out.push(line.replace(/ +((\x1b\[[0-9;?]*[A-Za-z])*)$/, "$1") + (active ? RESET : ""));
    }
    return out;
}

/** Superpone `top` sobre `base` desde la columna x. */
function overlay(base, top, x) {
    const tw = width(top);
    return slice(base, 0, x) + " ".repeat(Math.max(0, x - width(slice(base, 0, x)))) + top + slice(base, x + tw);
}

module.exports = { width, slice, fit, wrap, overlay, tokens, charWidth, RESET };
