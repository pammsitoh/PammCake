/**
 * components.js — piezas reutilizables del UI: encabezados, reglas,
 * tarjetas de resumen, listas y mensajes de estado.
 */

const T = require("./term");
const D = require("./dither");
const theme = require("./theme");
const { reveal } = require("./fx");

const IND = "  ";

/**
 * Encabezado de comando en UNA línea, que entra decodificándose con dither:
 *
 *   █▓▒░ pcake save  ·  Haunted House[hh] → Minecraft
 *
 * @param {string} cmd
 * @param {string|Array} [detail]  texto, o segmentos [texto, color] para colorear partes
 */
async function header(cmd, detail) {
    const extra = !detail ? [] : Array.isArray(detail) ? detail : [[detail, theme.muted]];
    console.log("");
    await reveal([
        ["█", theme.pink], ["▓", theme.rose], ["▒", theme.berry], ["░ ", theme.plum],
        ["pcake ", theme.muted],
        [cmd.toLowerCase(), theme.pink, true],
        ...(extra.length ? [["  ·  ", theme.faint], ...extra] : []),
    ]);
}

/** Regla horizontal disuelta. */
function rule(width = 46, dir = "out") {
    if (!T.colorEnabled) return console.log(IND + "-".repeat(width));
    console.log(IND + D.rule(width, [theme.pink, theme.berry, theme.plum], dir));
}

/**
 * Tarjeta de clave/valor con borde lateral dither.
 * @param {[string,string][]} rows
 * @param {string} [title]
 */
function card(rows, title) {
    const keyW = Math.max(...rows.map(([k]) => k.length)) + 2;
    // Borde izquierdo que se va oscureciendo con dither hacia abajo
    const total = rows.length + (title ? 1 : 0);
    const edgeRamp = [theme.pink, theme.rose, theme.berry];
    let line = 0;
    const edge = () => {
        const v = 1 - line / Math.max(total - 1, 1);
        const c = edgeRamp[edgeRamp.length - 1 - D.quantize(v, edgeRamp.length, 0, line++)];
        return T.fg(c, "▌");
    };
    if (title) console.log(`${IND}${edge()} ${T.bold(T.fg(theme.white, title))}`);
    rows.forEach(([k, v]) => {
        console.log(`${IND}${edge()} ${T.fg(theme.muted, k.padEnd(keyW))}${T.fg(theme.white, v)}`);
    });
    console.log("");
}

/** Lista de comandos / elementos: nombre + descripción. */
function list(items, nameW) {
    const w = nameW || Math.max(...items.map(([n]) => T.width(n))) + 3;
    items.forEach(([name, desc]) => {
        const pad = " ".repeat(Math.max(1, w - T.width(name)));
        console.log(`${IND}  ${T.fg(theme.pink, "▪")} ${T.fg(theme.white, name)}${pad}${T.fg(theme.muted, desc || "")}`);
    });
}

// ─── Mensajes de estado ──────────────────────────────────────────────────────

const mark = {
    ok:   () => T.fg(theme.ok, "✓"),
    err:  () => T.fg(theme.err, "✗"),
    warn: () => T.fg(theme.warn, "▲"),
    info: () => T.fg(theme.info, "◆"),
    step: () => T.fg(theme.pink, "◆"),
};

const success = (msg) => console.log(`${IND}${mark.ok()}  ${T.fg(theme.white, msg)}`);
const error = (msg) => console.log(`${IND}${mark.err()}  ${T.fg(theme.err, msg)}`);
const warn = (msg) => console.log(`${IND}${mark.warn()}  ${T.fg(theme.warn, msg)}`);
const info = (msg) => console.log(`${IND}${mark.info()}  ${T.fg(theme.muted, msg)}`);
const file = (msg) => console.log(`${IND}${T.fg(theme.ok, "+")}  ${T.fg(theme.white, msg)}`);

/**
 * Cierre de un comando en una línea (más los siguientes pasos, si hay):
 *
 *   ✓ Done! Your project is ready.
 *     siguiente  pcake watch · pcake save
 */
async function done(msg, next = [], files = []) {
    await reveal([["✓ ", theme.ok], [msg, theme.white, true]]);
    files.forEach((f) => console.log(`${IND}  ${T.fg(theme.ok, "+")} ${T.fg(theme.muted, f)}`));
    if (next.length) {
        const sep = T.fg(theme.faint, "  ·  ");
        console.log(`${IND}  ${T.fg(theme.faint, "siguiente")}  ${next.map(([cmd]) => T.fg(theme.pink, cmd)).join(sep)}`);
    }
    console.log("");
}

module.exports = { header, rule, card, list, success, error, warn, info, file, done, mark, IND };
