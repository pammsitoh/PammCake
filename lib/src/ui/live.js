/**
 * live.js — consola en vivo para procesos largos (pcake watch).
 *
 *   12:01:03  BP  sincronizado · reload all          ← eventos (se decodifican al entrar)
 *   12:01:09  TS  ✗ scripts/index.ts(3,1): ...
 *   ░▒▓█▓▒░ vigilando · BP 12:01:03 · ws ● · 14 syncs   ← barra de estado fija
 *
 * La barra de estado siempre es la última línea. Mientras Live está activo,
 * console.log/error/warn pasan por aquí para no romperla.
 * El plasma de la barra se "enciende" con cada evento y se apaga despacio.
 */

const util = require("util");
const T = require("./term");
const theme = require("./theme");
const { plasma } = require("./spinner");
const { cells, draw, decodeFrame, clip, IND } = require("./fx");

const KIND = {
    ok:   { icon: "✓", color: theme.white },
    info: { icon: "◆", color: theme.muted },
    warn: { icon: "▲", color: theme.warn },
    err:  { icon: "✗", color: theme.err },
};

const TAG_COLORS = {
    BP: theme.pink, RP: theme.rose, TS: theme.info, UI: theme.cream,
    WS: theme.ok, GIT: "#C9A7FF",
};

const DECODE_FRAMES = 7;

class Live {
    /**
     * @param {(ctx: { frame:number, energy:number, plasma:string }) => string} status
     */
    constructor(status, { farewell } = {}) {
        this.statusFn = status;
        this.farewell = farewell; // () => línea final al salir (Ctrl+C)
        this.frame = 0;
        this.energy = 1;
        this.timer = null;
        this.anim = null;          // evento que se está decodificando
        this.orig = null;
        this.active = T.animEnabled;
    }

    start() {
        if (!this.active) return this;
        T.hookExit();
        T.cursor.hide();

        this.orig = { log: console.log, error: console.error, warn: console.warn };
        const sink = (...a) => this.print(util.format(...a));
        console.log = console.error = console.warn = sink;

        process.on("exit", () => this._teardown());
        this.timer = setInterval(() => this._tick(), 45);
        this._status();
        return this;
    }

    /** Enciende el plasma de la barra de estado. */
    pulse(amount = 1) {
        this.energy = Math.max(this.energy, amount);
    }

    /**
     * Evento de una línea.
     * @param {string} tag   BP · RP · TS · UI · WS · GIT
     * @param {string} msg
     * @param {"ok"|"info"|"warn"|"err"} kind
     * @param {string} [note] texto tenue al final
     */
    event(tag, msg, kind = "ok", note) {
        const k = KIND[kind] || KIND.ok;
        const time = new Date().toLocaleTimeString("es", { hour12: false });
        const segs = [
            [time, theme.faint],
            ["  "],
            ["▌", TAG_COLORS[tag] || theme.pink],
            [tag.padEnd(4), TAG_COLORS[tag] || theme.pink, true],
            [k.icon + " ", kind === "ok" ? theme.ok : k.color],
            [msg, k.color],
            note ? ["  " + note, theme.faint] : null,
        ];
        this.pulse(kind === "info" ? 0.6 : 1);

        if (!this.active) {
            process.stdout.write(IND + draw(cells(segs)) + "\n");
            return;
        }
        this._finishAnim();
        const cs = cells(segs);
        this.anim = { cs, f: 0 };
        this._writeAbove(draw(decodeFrame(cs, 0)));
    }

    /** Imprime texto libre encima de la barra de estado. */
    print(text) {
        if (!this.active) {
            process.stdout.write(text + "\n");
            return;
        }
        this._finishAnim();
        String(text).split("\n").forEach((l) => this._writeAbove(l, true));
    }

    stop(finalLine) {
        this._teardown(finalLine);
    }

    // ── internos ──────────────────────────────────────────────────────────

    _writeAbove(line, raw = false) {
        const out = raw ? line : IND + line;
        process.stdout.write(T.cursor.clearLine + clip(out) + "\n");
        this._status();
    }

    _finishAnim() {
        if (!this.anim) return;
        const { cs } = this.anim;
        this.anim = null;
        // reescribe la línea de arriba ya decodificada
        process.stdout.write(T.cursor.clearLine + "\x1b[1A" + T.cursor.clearLine + clip(IND + draw(cs)) + "\n");
        this._status();
    }

    _tick() {
        this.frame++;
        this.energy = Math.max(0, this.energy - 0.025);
        if (this.anim) {
            this.anim.f++;
            if (this.anim.f >= DECODE_FRAMES) return this._finishAnim();
            const p = (this.anim.f / DECODE_FRAMES) * 1.35;
            process.stdout.write(
                T.cursor.clearLine + "\x1b[1A" + T.cursor.clearLine +
                clip(IND + draw(decodeFrame(this.anim.cs, p))) + "\n"
            );
        }
        this._status();
    }

    _status() {
        // Con poca energía el plasma avanza más lento
        const f = Math.floor(this.frame * (0.35 + 0.65 * this.energy));
        const line = this.statusFn({ frame: this.frame, energy: this.energy, plasma: plasma(f, this.energy, 7) });
        process.stdout.write(`\x1b[?2026h${T.cursor.clearLine}${clip(IND + line)}\x1b[?2026l`);
    }

    _teardown(finalLine) {
        if (!this.timer) return;
        if (!finalLine && this.farewell) finalLine = this.farewell();
        clearInterval(this.timer);
        this.timer = null;
        if (this.anim) this._finishAnim();
        process.stdout.write(T.cursor.clearLine);
        if (finalLine) process.stdout.write(IND + finalLine + "\n");
        if (this.orig) Object.assign(console, this.orig);
        T.cursor.show();
    }
}

module.exports = { Live };
