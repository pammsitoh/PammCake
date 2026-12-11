/**
 * bridge.js — puente WebSocket con Minecraft Bedrock.
 *
 * Minecraft es el cliente: en el juego se escribe `/connect localhost:8080`
 * (o `/wsserver`) y se conecta a este servidor. Desde aquí se le pueden mandar
 * comandos (commandRequest → commandResponse) y suscribirse a eventos
 * (PlayerMessage, BlockPlaced, ...).
 *
 *   const b = new MinecraftBridge();
 *   await b.listen(8080);
 *   const r = await b.command("say hola");   // { ok, statusCode, statusMessage, body }
 *   b.events({ since: 0 })                    // eventos recientes
 *
 * No escribe nada en stdout (el servidor MCP usa stdout para el protocolo).
 */

const EventEmitter = require("events");
const { WebSocketServer } = require("ws");
const { randomUUID } = require("crypto");

const MAX_EVENTS = 500;     // eventos que se guardan en memoria
const MAX_IN_FLIGHT = 50;   // Minecraft rechaza más de ~100 comandos pendientes
const NOISY = new Set(["PlayerTransform"]); // demasiados: no se guardan salvo suscripción explícita

class MinecraftBridge extends EventEmitter {
    constructor({ subscribe = ["PlayerMessage"] } = {}) {
        super();
        this.port = null;
        this.wss = null;
        this.clients = [];          // sockets de Minecraft, el primero es el activo
        this.pending = new Map();   // requestId → { resolve, timer }
        this.queue = [];            // comandos esperando turno
        this.inFlight = 0;
        this.subs = new Set(subscribe);
        this.log = [];              // { seq, time, name, body }
        this.seq = 0;
        this.since = Date.now();
    }

    get connected() {
        return this.clients.length > 0;
    }

    /** Abre el servidor; si el puerto está ocupado prueba los siguientes. */
    async listen(port = 8080, tries = 10) {
        for (let p = port; p < port + tries; p++) {
            try {
                await this._open(p);
                this.port = p;
                return p;
            } catch (err) {
                if (err.code !== "EADDRINUSE") throw err;
            }
        }
        throw new Error(`Los puertos ${port}–${port + tries - 1} están ocupados.`);
    }

    _open(port) {
        return new Promise((resolve, reject) => {
            const wss = new WebSocketServer({ port });
            const fail = (err) => { wss.close(); reject(err); };
            wss.once("error", fail);
            wss.once("listening", () => {
                wss.off("error", fail);
                wss.on("error", (err) => this.emit("error", err));
                wss.on("connection", (ws, req) => this._accept(ws, req));
                this.wss = wss;
                resolve();
            });
        });
    }

    _accept(ws, req) {
        this.clients.push(ws);
        const address = req && req.socket ? req.socket.remoteAddress : "";
        ws.on("message", (raw) => {
            let data;
            try { data = JSON.parse(raw.toString()); } catch { return; }
            this._message(data);
        });
        ws.on("close", () => {
            this.clients = this.clients.filter((c) => c !== ws);
            if (!this.connected) this._failPending("Minecraft se desconectó.");
            this.emit("disconnect", { address });
        });
        ws.on("error", () => {});
        for (const name of this.subs) this._send(ws, "subscribe", { eventName: name });
        this.emit("connect", { address });
    }

    _message(data) {
        const h = data.header || {};
        const body = data.body || {};
        if (h.messagePurpose === "commandResponse" || h.messagePurpose === "error") {
            const p = this.pending.get(h.requestId);
            if (p) {
                this.pending.delete(h.requestId);
                clearTimeout(p.timer);
                this.inFlight--;
                const statusCode = body.statusCode !== undefined ? body.statusCode : (h.messagePurpose === "error" ? -1 : 0);
                p.resolve({ ok: statusCode >= 0, statusCode, statusMessage: body.statusMessage || "", body });
                this._pump();
            }
            return;
        }
        if (h.messagePurpose === "event") {
            const name = h.eventName || body.eventName || "Evento";
            if (NOISY.has(name) && !this.subs.has(name)) return;
            const ev = { seq: ++this.seq, time: Date.now(), name, body };
            this.log.push(ev);
            if (this.log.length > MAX_EVENTS) this.log.shift();
            this.emit("event", ev);
        }
    }

    _send(ws, purpose, body, requestId = randomUUID()) {
        if (!ws || ws.readyState !== 1) return null;
        ws.send(JSON.stringify({
            header: { version: 1, requestId, messagePurpose: purpose, messageType: "commandRequest" },
            body,
        }));
        return requestId;
    }

    /**
     * Ejecuta un comando en el juego (sin la "/" inicial; si viene, se quita).
     * @returns {Promise<{ok:boolean, statusCode:number, statusMessage:string, body:object}>}
     */
    command(line, { timeout = 10000 } = {}) {
        const commandLine = String(line).trim().replace(/^\/+/, "");
        if (!commandLine) return Promise.resolve({ ok: false, statusCode: -1, statusMessage: "Comando vacío.", body: {} });
        if (!this.connected) return Promise.reject(new Error(this.hint()));
        return new Promise((resolve) => {
            this.queue.push({ commandLine, timeout, resolve });
            this._pump();
        });
    }

    _pump() {
        while (this.inFlight < MAX_IN_FLIGHT && this.queue.length) {
            const job = this.queue.shift();
            const ws = this.clients[0];
            const id = this._send(ws, "commandRequest", { version: 1, commandLine: job.commandLine, origin: { type: "player" } });
            if (!id) {
                job.resolve({ ok: false, statusCode: -1, statusMessage: "Minecraft no está conectado.", body: {} });
                continue;
            }
            this.inFlight++;
            const timer = setTimeout(() => {
                if (!this.pending.has(id)) return;
                this.pending.delete(id);
                this.inFlight--;
                job.resolve({ ok: false, statusCode: -1, statusMessage: `Sin respuesta tras ${job.timeout / 1000}s.`, body: {} });
                this._pump();
            }, job.timeout);
            this.pending.set(id, { resolve: job.resolve, timer });
            this.emit("command", job.commandLine);
        }
    }

    _failPending(msg) {
        for (const [id, p] of this.pending) {
            clearTimeout(p.timer);
            p.resolve({ ok: false, statusCode: -1, statusMessage: msg, body: {} });
            this.pending.delete(id);
        }
        this.inFlight = 0;
        for (const job of this.queue.splice(0)) job.resolve({ ok: false, statusCode: -1, statusMessage: msg, body: {} });
    }

    subscribe(name) {
        this.subs.add(name);
        for (const ws of this.clients) this._send(ws, "subscribe", { eventName: name });
    }

    unsubscribe(name) {
        this.subs.delete(name);
        for (const ws of this.clients) this._send(ws, "unsubscribe", { eventName: name });
    }

    /** Eventos con seq > since, filtrados por nombre. */
    events({ since = 0, names = null, limit = 50 } = {}) {
        const want = names && names.length ? new Set(names) : null;
        const list = this.log.filter((e) => e.seq > since && (!want || want.has(e.name)));
        return list.slice(-limit);
    }

    /** Espera hasta que haya eventos nuevos (o hasta `ms`). */
    waitEvents(opts, ms) {
        const now = this.events(opts);
        if (now.length || !ms) return Promise.resolve(now);
        return new Promise((resolve) => {
            const done = () => { clearTimeout(timer); this.off("event", onEv); resolve(this.events(opts)); };
            const onEv = () => { if (this.events(opts).length) done(); };
            const timer = setTimeout(done, ms);
            this.on("event", onEv);
        });
    }

    /** Espera a que Minecraft se conecte (o hasta `ms`). */
    waitConnection(ms) {
        if (this.connected || !ms) return Promise.resolve(this.connected);
        return new Promise((resolve) => {
            const done = (v) => { clearTimeout(timer); this.off("connect", onC); resolve(v); };
            const onC = () => done(true);
            const timer = setTimeout(() => done(false), ms);
            this.on("connect", onC);
        });
    }

    hint() {
        return `Minecraft no está conectado. En el juego (con trucos activados) escribe: /connect localhost:${this.port}`;
    }

    close() {
        this._failPending("Servidor cerrado.");
        for (const ws of this.clients) try { ws.close(); } catch {}
        if (this.wss) this.wss.close();
    }
}

module.exports = { MinecraftBridge };
