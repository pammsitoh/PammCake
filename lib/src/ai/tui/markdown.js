/**
 * markdown.js — Markdown → líneas de terminal con estilo PCake.
 *
 * Soporta: títulos, párrafos, listas (con sangría colgante), citas, reglas,
 * bloques de código (con fondo), tablas simples e inline: **negrita**,
 * *cursiva*, `código`, [enlaces](url).
 */

const T = require("../../ui/term");
const theme = require("../../ui/theme");
const { wrap, width, fit } = require("./text");

const C = {
    text: T.hex("#EDE3E8"),
    head: T.hex(theme.pink),
    bold: T.hex(theme.white),
    code: T.hex("#FFB3C1"),
    codeBg: T.hex("#22161F"),
    codeText: T.hex("#E7DCE3"),
    muted: T.hex(theme.muted),
    faint: T.hex(theme.faint),
    link: T.hex(theme.info),
};

const sgr = (rgb, extra = "") => (T.colorEnabled ? `\x1b[0m${extra}${T.fgCode(rgb)}` : "");
const BOLD = "\x1b[1m", ITAL = "\x1b[3m";

/** Inline markdown → string con ANSI. `base` es el estilo de fondo. */
function inline(text, base = sgr(C.text)) {
    let out = base;
    const re = /(\*\*|__)(.+?)\1|`([^`]+)`|\*([^*\s][^*]*?)\*|(?<![\w])_([^_\s][^_]*?)_(?![\w])|\[([^\]]+)\]\(([^)]+)\)/g;
    let last = 0, m;
    while ((m = re.exec(text))) {
        out += text.slice(last, m.index);
        if (m[2] !== undefined) out += sgr(C.bold, BOLD) + m[2] + base;
        else if (m[3] !== undefined) out += sgr(C.code) + m[3] + base;
        else if (m[4] !== undefined || m[5] !== undefined) out += sgr(C.text, ITAL) + (m[4] || m[5]) + base;
        else if (m[6] !== undefined) out += sgr(C.link) + m[6] + base + sgr(C.faint) + ` (${m[7]})` + base;
        last = re.lastIndex;
    }
    return out + text.slice(last) + (T.colorEnabled ? "\x1b[0m" : "");
}

/** Bloque de código con fondo y etiqueta del lenguaje. */
function codeBlock(lines, lang, w) {
    const inner = Math.max(10, w - 2);
    const bg = T.colorEnabled ? T.bgCode(C.codeBg) : "";
    const row = (s, color = C.codeText) => `${bg}${T.colorEnabled ? T.fgCode(color) : ""} ${fit(s, inner, { ellipsis: true })} ${T.colorEnabled ? "\x1b[0m" : ""}`;
    const out = [];
    out.push(row(lang ? `▌${lang}` : "", C.faint));
    for (const l of lines) {
        const expanded = l.replace(/\t/g, "    ");
        // las líneas largas se parten, no se cortan
        if (width(expanded) <= inner) out.push(row(expanded));
        else for (const part of wrap(expanded, inner)) out.push(row(part));
    }
    out.push(row(""));
    return out;
}

function table(rows, w) {
    const cells = rows
        .filter((r) => !/^\s*\|?\s*:?-{2,}/.test(r))
        .map((r) => r.replace(/^\s*\||\|\s*$/g, "").split("|").map((c) => c.trim()));
    const cols = Math.max(...cells.map((r) => r.length));
    const widths = Array.from({ length: cols }, (_, i) => Math.max(...cells.map((r) => width(r[i] || ""))));
    const total = widths.reduce((a, b) => a + b, 0) + (cols - 1) * 3;
    if (total > w) {
        // no cabe: una línea por fila
        return cells.flatMap((r, i) => wrap(inline(r.join("  ·  "), i === 0 ? sgr(C.bold, BOLD) : undefined), w));
    }
    const sep = T.colorEnabled ? `${sgr(C.faint)} │ \x1b[0m` : " | ";
    return cells.map((r, i) => r.map((c, k) => fit(inline(c, i === 0 ? sgr(C.bold, BOLD) : undefined), widths[k])).join(sep))
        .flatMap((line, i) => (i === 0 ? [line, T.fg(theme.faint, widths.map((x) => "─".repeat(x)).join("─┼─"))] : [line]));
}

/**
 * @param {string} md
 * @param {number} w  ancho disponible
 * @returns {string[]}
 */
function render(md, w) {
    const src = String(md).replace(/\r\n/g, "\n").split("\n");
    const out = [];
    let i = 0;
    while (i < src.length) {
        const line = src[i];

        // Bloque de código ```lang (si no se cierra, sigue hasta el final: streaming)
        const fence = line.match(/^\s*(```|~~~)\s*([\w+-]*)/);
        if (fence) {
            const body = [];
            i++;
            while (i < src.length && !src[i].trim().startsWith(fence[1])) body.push(src[i++]);
            i++;
            out.push(...codeBlock(body, fence[2], w));
            continue;
        }

        // Tabla
        if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < src.length && /^\s*\|?\s*:?-{2,}/.test(src[i + 1])) {
            const rows = [];
            while (i < src.length && /^\s*\|/.test(src[i])) rows.push(src[i++]);
            out.push(...table(rows, w));
            continue;
        }

        const h = line.match(/^(#{1,6})\s+(.*)$/);
        if (h) {
            const mark = h[1].length <= 2 ? "█▓▒░ " : "▒░ ";
            if (out.length && out[out.length - 1] !== "") out.push("");
            out.push(...wrap(T.fg(theme.pink, mark) + inline(h[2], sgr(C.head, BOLD)), w));
            i++;
            continue;
        }

        if (/^\s*([-*_])\s*\1\s*\1[\s\-*_]*$/.test(line)) {
            out.push(T.fg(theme.faint, "─".repeat(Math.min(w, 40))));
            i++;
            continue;
        }

        const quote = line.match(/^\s*>\s?(.*)$/);
        if (quote) {
            const bar = T.fg(theme.berry, "▌ ");
            wrap(inline(quote[1], sgr(C.muted, ITAL)), w - 2).forEach((l) => out.push(bar + l));
            i++;
            continue;
        }

        const li = line.match(/^(\s*)([-*+]|\d+[.)])\s+(\[[ xX]\]\s+)?(.*)$/);
        if (li) {
            const depth = Math.floor(li[1].replace(/\t/g, "  ").length / 2);
            const indent = "  ".repeat(depth);
            let bullet = /\d/.test(li[2]) ? li[2] : ["▪", "▫", "·"][depth % 3];
            if (li[3]) bullet = /x/i.test(li[3]) ? "✓" : "□";
            const lead = `${indent}${T.fg(theme.pink, bullet)} `;
            const hang = " ".repeat(width(indent) + width(bullet) + 1);
            wrap(inline(li[4]), Math.max(10, w - width(hang))).forEach((l, k) => out.push((k === 0 ? lead : hang) + l));
            i++;
            continue;
        }

        if (!line.trim()) {
            if (out.length && out[out.length - 1] !== "") out.push("");
            i++;
            continue;
        }

        out.push(...wrap(inline(line), w));
        i++;
    }
    while (out.length && out[out.length - 1] === "") out.pop();
    return out;
}

module.exports = { render, inline };
