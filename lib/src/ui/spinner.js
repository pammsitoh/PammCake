/**
 * spinner.js — indicador de tarea con "plasma" dither.
 *
 *   ░▒▓█▓▒░  Instalando dependencias...     ← onda que se mueve
 *   ███▓▒░    42%  Empaquetando...           ← con .progress(p)
 *
 * Sin TTY imprime una línea por paso, sin animación.
 */

const T = require("./term");
const D = require("./dither");
const theme = require("./theme");

const BAR = 8;
const PINKS = [theme.white, theme.pink, theme.rose, theme.berry, theme.plum].map(T.hex);

/**
 * Onda de plasma con dither.
 * @param {number} frame   fotograma actual (el "tiempo")
 * @param {number} energy  0 = reposo (tenue, lenta) · 1 = actividad (brillante)
 * @param {number} width   ancho en caracteres
 */
function plasma(frame, energy = 1, width = BAR) {
    let out = "";
    for (let x = 0; x < width; x++) {
        const v = 0.5 + 0.5 * Math.sin(x * 0.75 - frame * 0.32) * Math.cos(x * 0.2 + frame * 0.11);
        const lv = v * (0.35 + 0.65 * energy);
        const ch = D.SHADES[Math.max(1, D.quantize(lv, D.SHADES.length, x, frame))];
        // Con poca energía la paleta se corre hacia los tonos oscuros
        const shift = (1 - energy) * 0.55;
        const c = PINKS[D.quantize(Math.min(1, 1 - v * (1 - shift) + shift * 0.6), PINKS.length, x + frame, x)];
        out += T.fgCode(c) + ch;
    }
    return out + T.RESET;
}

function progressBar(p, frame, width = BAR) {
    let out = "";
    const filled = p * width;
    for (let x = 0; x < width; x++) {
        // El borde de avance se "disuelve" con dither
        const local = Math.max(0, Math.min(1, filled - x + 0.5));
        const ch = D.SHADES[D.quantize(local, D.SHADES.length, x, frame)];
        const c = T.mix(T.hex(theme.pink), T.hex(theme.berry), x / width);
        out += T.fgCode(local > 0 ? c : T.hex(theme.faint)) + (local > 0 ? ch : "·");
    }
    return out + T.RESET;
}

class Spinner {
    static active = null;

    constructor(text) {
        this.text = text;
        this.frame = 0;
        this.timer = null;
        this.p = null;
    }

    start(text) {
        if (text) this.text = text;
        Spinner.active = this;
        if (!T.animEnabled) {
            console.log(`  ${T.fg(theme.pink, "…")}  ${T.fg(theme.muted, this.text)}`);
            return this;
        }
        T.hookExit();
        T.cursor.hide();
        this.timer = setInterval(() => this._tick(), 50);
        this._tick();
        return this;
    }

    update(text) {
        this.text = text;
        return this;
    }

    /** Pasa a modo barra de progreso (p ∈ 0..1). */
    progress(p, text) {
        this.p = Math.max(0, Math.min(1, p));
        if (text) this.text = text;
        return this;
    }

    succeed(text) { this._end(T.fg(theme.ok, "✓"), T.fg(theme.white, text || this.text)); }
    fail(text)    { this._end(T.fg(theme.err, "✗"), T.fg(theme.err, text || this.text)); }
    warn(text)    { this._end(T.fg(theme.warn, "▲"), T.fg(theme.warn, text || this.text)); }

    _tick() {
        this.frame++;
        let lead;
        if (this.p == null) {
            lead = plasma(this.frame);
        } else {
            const pct = String(Math.round(this.p * 100)).padStart(3) + "%";
            lead = progressBar(this.p, this.frame) + " " + T.fg(theme.pink, pct);
        }
        const line = `  ${lead}  ${T.fg(theme.muted, this.text)}`;
        process.stdout.write(T.cursor.clearLine + clip(line));
    }

    /** Cierra como fallido el spinner que siga girando (útil en un catch). */
    static failActive(text) {
        if (Spinner.active) Spinner.active.fail(text);
    }

    _end(icon, msg) {
        if (Spinner.active === this) Spinner.active = null;
        if (this.ended) return;
        this.ended = true;
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
            process.stdout.write(T.cursor.clearLine);
            T.cursor.show();
        }
        console.log(`  ${icon}  ${msg}`);
    }
}

// Evita que una línea larga salte de renglón y rompa la animación.
function clip(line) {
    const max = T.columns() - 1;
    if (T.width(line) <= max) return line;
    let out = "", w = 0;
    const parts = line.split(/(\x1b\[[0-9;?]*[A-Za-z])/);
    for (const part of parts) {
        if (part.startsWith("\x1b[")) { out += part; continue; }
        for (const ch of part) {
            if (w >= max - 1) return out + "…" + T.RESET;
            out += ch; w++;
        }
    }
    return out;
}

/** Atajo: corre `fn` con un spinner y lo cierra según el resultado. */
async function task(text, fn, doneText) {
    const sp = new Spinner(text).start();
    try {
        const r = await fn(sp);
        sp.succeed(doneText || text.replace(/\.\.\.$/, ""));
        return r;
    } catch (err) {
        sp.fail(`${text.replace(/\.\.\.$/, "")} — ${err.message}`);
        throw err;
    }
}

module.exports = { Spinner, task, plasma, progressBar };
