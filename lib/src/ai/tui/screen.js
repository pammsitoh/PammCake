/**
 * screen.js — terminal a pantalla completa:
 *   - pantalla alternativa, modo raw, pegado entre corchetes, rueda del mouse
 *   - dibujo por diferencias (solo reescribe las líneas que cambian)
 *   - lector de teclas propio (flechas, ctrl, alt, pegado, rueda)
 *
 * Recibe los streams por parámetro para poder probarla sin terminal real.
 */

const { EventEmitter } = require("events");
const { fit } = require("./text");

const CSI_KEYS = {
    A: "up", B: "down", C: "right", D: "left", H: "home", F: "end", Z: "tab",
    "1~": "home", "4~": "end", "7~": "home", "8~": "end",
    "2~": "insert", "3~": "delete", "5~": "pageup", "6~": "pagedown",
};

/** Convierte bytes de la terminal en eventos de tecla. */
class KeyParser {
    constructor(emit) {
        this.emit = emit;
        this.paste = null; // texto acumulado durante un pegado
    }

    feed(data) {
        let s = data.toString("utf8");

        // Sin pegado entre corchetes (algunas consolas de Windows): un bloque
        // de varios caracteres con saltos de línea en medio es un pegado.
        if (this.paste === null && !s.includes("\x1b") && s.length > 2 && /[\r\n]./.test(s)) {
            this.emit({ paste: s.replace(/\r\n?/g, "\n") });
            return;
        }

        let i = 0;
        while (i < s.length) {
            if (this.paste !== null) {
                const end = s.indexOf("\x1b[201~", i);
                if (end < 0) { this.paste += s.slice(i); return; }
                this.paste += s.slice(i, end);
                this.emit({ paste: this.paste.replace(/\r\n?/g, "\n") });
                this.paste = null;
                i = end + 6;
                continue;
            }
            const c = s[i];
            if (c === "\x1b") {
                if (s.startsWith("\x1b[200~", i)) { this.paste = ""; i += 6; continue; }
                // Rueda del mouse (SGR): ESC [ < b ; x ; y M/m
                const mouse = /^\x1b\[<(\d+);(\d+);(\d+)([Mm])/.exec(s.slice(i));
                if (mouse) {
                    const b = Number(mouse[1]);
                    if (b === 64) this.emit({ name: "wheelup" });
                    else if (b === 65) this.emit({ name: "wheeldown" });
                    i += mouse[0].length;
                    continue;
                }
                const csi = /^\x1b[[O]([0-9;]*)([A-Za-z~])/.exec(s.slice(i));
                if (csi) {
                    const params = csi[1].split(";");
                    const mod = Number(params[1] || 1) - 1;
                    const code = csi[2] === "~" ? `${params[0]}~` : csi[2];
                    const name = CSI_KEYS[code];
                    if (name) {
                        this.emit({ name, shift: !!(mod & 1) || code === "Z", meta: !!(mod & 2), ctrl: !!(mod & 4) });
                    }
                    i += csi[0].length;
                    continue;
                }
                // alt+tecla
                const next = s[i + 1];
                if (next === "\r" || next === "\n") { this.emit({ name: "enter", meta: true }); i += 2; continue; }
                if (next && next !== "\x1b") { this.emit({ name: next.toLowerCase(), ch: next, meta: true }); i += 2; continue; }
                this.emit({ name: "escape" });
                i++;
                continue;
            }
            if (c === "\r") { this.emit({ name: "enter" }); i += s[i + 1] === "\n" ? 2 : 1; continue; }
            if (c === "\n") { this.emit({ name: "enter", ctrl: true }); i++; continue; } // ctrl+j
            if (c === "\t") { this.emit({ name: "tab" }); i++; continue; }
            if (c === "\x7f" || c === "\b") { this.emit({ name: "backspace", ctrl: c === "\b" }); i++; continue; }
            const code = c.charCodeAt(0);
            if (code < 32) {
                this.emit({ name: String.fromCharCode(code + 96), ctrl: true });
                i++;
                continue;
            }
            const cp = s.codePointAt(i);
            const ch = String.fromCodePoint(cp);
            this.emit({ name: ch, ch });
            i += ch.length;
        }
    }
}

class Screen extends EventEmitter {
    constructor({ input = process.stdin, output = process.stdout, mouse = true } = {}) {
        super();
        this.input = input;
        this.output = output;
        this.mouse = mouse;
        this.prev = [];
        this.started = false;
        this.parser = new KeyParser((k) => this.emit("key", k));
        this.onData = (d) => this.parser.feed(d);
        this.onResize = () => { this.prev = []; this.emit("resize"); };
    }

    get cols() { return this.output.columns || Number(process.env.COLUMNS) || 100; }
    get rows() { return this.output.rows || Number(process.env.LINES) || 30; }

    start() {
        if (this.started) return;
        this.started = true;
        if (this.input.isTTY && this.input.setRawMode) this.input.setRawMode(true);
        this.input.resume();
        this.input.on("data", this.onData);
        this.output.on("resize", this.onResize);
        this.output.write(
            "\x1b[?1049h" + "\x1b[2J\x1b[H" + "\x1b[?25l" + "\x1b[?2004h" +
            (this.mouse ? "\x1b[?1000h\x1b[?1006h" : ""),
        );
    }

    stop() {
        if (!this.started) return;
        this.started = false;
        this.input.off("data", this.onData);
        this.output.off("resize", this.onResize);
        this.output.write(
            (this.mouse ? "\x1b[?1006l\x1b[?1000l" : "") +
            "\x1b[?2004l" + "\x1b[0m" + "\x1b[?25h" + "\x1b[?1049l",
        );
        if (this.input.isTTY && this.input.setRawMode) this.input.setRawMode(false);
        this.input.pause();
    }

    /**
     * @param {string[]} lines  una por fila (se ajustan al ancho)
     * @param {{row:number,col:number}|null} cursor
     */
    draw(lines, cursor) {
        const W = this.cols, H = this.rows;
        let buf = "\x1b[?2026h\x1b[?25l";
        for (let r = 0; r < H; r++) {
            // la última celda de la última fila se deja libre para que no haga scroll
            const line = fit(lines[r] || "", r === H - 1 ? W - 1 : W, { ellipsis: false });
            if (line !== this.prev[r]) {
                buf += `\x1b[${r + 1};1H\x1b[0m${line}\x1b[0m`;
                this.prev[r] = line;
            }
        }
        this.prev.length = H;
        if (cursor) buf += `\x1b[${cursor.row + 1};${cursor.col + 1}H\x1b[?25h`;
        buf += "\x1b[?2026l";
        this.output.write(buf);
    }

    invalidate() {
        this.prev = [];
    }
}

module.exports = { Screen, KeyParser };
