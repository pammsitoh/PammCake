/**
 * pipeline.js — varios pasos en UNA sola línea.
 *
 * Mientras corre:
 *   ░▒▓█▓▒░  TS ✓  BP ◆  RP ·   copiando Behavior Pack
 * Al terminar, la línea se reemplaza (con decodificación dither) por:
 *   ✓ Guardado  ·  TS ✓ BP ✓ RP ✓  ·  0.42s
 *
 *   const pipe = new Pipeline([["ts", "TS"], ["bp", "BP"]]).start();
 *   await pipe.step("ts", "compilando", fn, { soft: true }); // soft: un error no corta
 *   await pipe.done("Guardado");
 */

const T = require("./term");
const D = require("./dither");
const theme = require("./theme");
const { plasma, progressBar } = require("./spinner");
const { paint, reveal, clip, elapsed, IND } = require("./fx");

const PINK = T.hex(theme.pink);
const WHITE = T.hex(theme.white);

class Pipeline {
    /** @param {[string,string][]} steps  pares [id, etiqueta] */
    constructor(steps) {
        this.steps = steps.map(([id, label]) => ({ id, label, state: "pending", error: null }));
        this.text = "";
        this.frame = 0;
        this.timer = null;
        this.p = null;
        this.t0 = Date.now();
        this.errors = [];
    }

    start() {
        this.t0 = Date.now();
        if (!T.animEnabled) return this;
        T.hookExit();
        T.cursor.hide();
        this.timer = setInterval(() => this._render(), 50);
        this._render();
        return this;
    }

    _get(id) {
        const s = this.steps.find((x) => x.id === id);
        if (!s) throw new Error(`Paso desconocido: ${id}`);
        return s;
    }

    /** Corre un paso. Con { soft: true } un error marca el paso con ▲ y sigue. */
    async step(id, text, fn, { soft = false } = {}) {
        const s = this._get(id);
        s.state = "active";
        this.text = text;
        this.p = null;
        try {
            const r = await fn(this);
            s.state = "ok";
            return r;
        } catch (err) {
            s.error = err;
            this.errors.push({ step: s, err });
            if (soft) {
                s.state = "warn";
                return undefined;
            }
            s.state = "fail";
            await this.fail(`${s.label} — ${err.message}`);
            throw err;
        }
    }

    /** Marca un paso como saltado (no aparece en el resumen). */
    skip(id) {
        this._get(id).state = "skip";
    }

    /** Muestra una barra de progreso en vez del plasma (p ∈ 0..1). */
    progress(p, text) {
        this.p = Math.max(0, Math.min(1, p));
        if (text) this.text = text;
    }

    _chips(live) {
        const segs = [];
        for (const s of this.steps) {
            if (s.state === "skip") continue;
            if (s.state === "active" && live) {
                // Etiqueta activa con brillo dither que se mueve
                [...s.label].forEach((ch, i) => {
                    const on = D.bayer(i + this.frame, this.frame >> 1) < 0.5;
                    segs.push([ch, on ? WHITE : PINK, true]);
                });
                segs.push([" ◆", theme.pink]);
            } else if (s.state === "ok") {
                segs.push([s.label, theme.white], [" ✓", theme.ok]);
            } else if (s.state === "warn") {
                segs.push([s.label, theme.warn], [" ▲", theme.warn]);
            } else if (s.state === "fail") {
                segs.push([s.label, theme.err], [" ✗", theme.err]);
            } else {
                segs.push([s.label, theme.faint], [" ·", theme.faint]);
            }
            segs.push(["  "]);
        }
        return segs;
    }

    _render() {
        this.frame++;
        const lead = this.p == null
            ? plasma(this.frame)
            : progressBar(this.p, this.frame) + " " + T.fg(theme.pink, `${Math.round(this.p * 100)}%`.padStart(4));
        const line = `${IND}${lead}  ${paint(this._chips(true))} ${T.fg(theme.muted, this.text)}`;
        process.stdout.write(T.cursor.clearLine + clip(line));
    }

    _stop() {
        if (this.timer) {
            clearInterval(this.timer);
            this.timer = null;
            process.stdout.write(T.cursor.clearLine);
        }
    }

    /** Cierra con éxito: una sola línea de resumen. */
    async done(msg, extra = []) {
        this._stop();
        const warn = this.steps.some((s) => s.state === "warn");
        await reveal([
            warn ? ["▲ ", theme.warn] : ["✓ ", theme.ok],
            [msg, theme.white, true],
            ["  ·  ", theme.faint],
            ...this._chips(false),
            [elapsed(Date.now() - this.t0), theme.muted],
            ...extra,
        ]);
    }

    /** Cierra con error. */
    async fail(msg) {
        this._stop();
        await reveal([["✗ ", theme.err], [msg, theme.err]]);
    }
}

module.exports = { Pipeline };
