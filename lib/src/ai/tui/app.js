/**
 * app.js — interfaz de `pcake ai` (pantalla completa, estilo opencode).
 *
 *   ┌ █▓▒░ pcake ai · addony · anthropic/claude-opus-5-5 ─────── ~/proyecto ┐
 *   │ conversación (markdown, herramientas, diffs)          │ barra lateral │
 *   │                                                       │ sesión, ctx,  │
 *   │                                                       │ tareas, files │
 *   │ ▌❯ entrada (varias líneas)                                            │
 *   └ ▒▓█ trabajando · 12s · esc interrumpe           enter enviar · / … ┘
 *
 * Diálogos: /models, /connect, /sessions, /skills, /effort, /help.
 */

const fs = require("fs");
const path = require("path");
const T = require("../../ui/term");
const theme = require("../../ui/theme");
const D = require("../../ui/dither");
const { wordmark } = require("../../ui/sprites");
const { plasma } = require("../../ui/spinner");
const store = require("../store");
const providers = require("../providers");
const skillsMod = require("../skills");
const { Session } = require("../agent");
const { Screen } = require("./screen");
const md = require("./markdown");
const fx = require("./fx");
const { width, fit, wrap, slice, overlay } = require("./text");

// ─── estilo ──────────────────────────────────────────────────────────────────

const c = (hexStr) => (s) => T.fg(hexStr, s);
const pink = c(theme.pink), rose = c(theme.rose), berry = c(theme.berry);
const muted = c(theme.muted), faint = c(theme.faint), white = c(theme.white);
const ok = c(theme.ok), warn = c(theme.warn), err = c(theme.err), info = c(theme.info);
const bold = (s) => (T.colorEnabled ? `\x1b[1m${s}\x1b[22m` : s);
const BG_BOX = T.hex("#1E1219");
const BG_DLG = T.hex("#170D14");
const BG_SEL = T.hex("#3A1830");
const bg = (rgb, s) => (T.colorEnabled ? `${T.bgCode(rgb)}${String(s).replace(/\x1b\[0m/g, `\x1b[0m${T.bgCode(rgb)}`)}\x1b[0m` : s);

const SIDEBAR_MIN = 110;
const MODEL_SPIN = 24; // grados por segundo del giro continuo de los modelos
const SIDEBAR_W = 34;

const COMMANDS = [
    ["/models", "elegir el modelo"],
    ["/connect", "conectar un proveedor con tu API key"],
    ["/new", "nueva conversación"],
    ["/sessions", "abrir una conversación anterior"],
    ["/skills", "activar o desactivar skills (todas activas por defecto)"],
    ["/effort", "esfuerzo de razonamiento (Anthropic)"],
    ["/compact", "resumir la conversación para liberar contexto"],
    ["/ver", "ver un modelo de Blockbench en 3D: /ver ruta.geo.json"],
    ["/minecraft", "conectar Minecraft Bedrock: el agente manda comandos y lee el chat"],
    ["/help", "atajos y comandos"],
    ["/exit", "salir"],
];
const ALIASES = { "/view": "/ver", "/clear": "/new", "/quit": "/exit", "/model": "/models", "/login": "/connect", "/skill": "/skills", "/mc": "/minecraft", "/mcp": "/minecraft" };

const TOOL_LABEL = {
    read_file: "Leer", write_file: "Escribir", edit_file: "Editar", list_dir: "Listar", glob: "Buscar",
    grep: "Grep", bash: "Bash", web_fetch: "Web", todo_write: "Tareas", skill: "Skill", view_model: "Modelo",
    minecraft_status: "Minecraft", minecraft_command: "Minecraft", minecraft_events: "Chat MC", minecraft_subscribe: "Evento MC",
};

function skillsLabel(session) {
    const a = session.activeSkills || [];
    if (!a.length) return "sin skills";
    return a.length === 1 ? a[0].name : `${a.length} skills`;
}

function toolTarget(name, i) {
    if (!i) return "";
    switch (name) {
        case "read_file": case "write_file": case "edit_file": case "view_model": return i.path || "";
        case "list_dir": return i.path || ".";
        case "glob": return i.pattern || "";
        case "grep": return `/${i.pattern || ""}/`;
        case "bash": return i.description || i.command || "";
        case "web_fetch": return i.url || "";
        case "skill": return i.name || "";
        case "minecraft_command": return i.commands && i.commands.length > 1 ? `${i.commands.length} comandos` : "/" + String((i.commands && i.commands[0]) || i.command || "").replace(/^\/+/, "");
        case "minecraft_subscribe": return i.event || "";
        default: return "";
    }
}

const fmtK = (n) => (n >= 1000 ? `${(n / 1000).toFixed(n >= 100000 ? 0 : 1)}k` : String(n || 0));

function ago(ms) {
    const s = Math.round((Date.now() - ms) / 1000);
    if (s < 60) return "ahora";
    if (s < 3600) return `hace ${Math.round(s / 60)} min`;
    if (s < 86400) return `hace ${Math.round(s / 3600)} h`;
    return `hace ${Math.round(s / 86400)} d`;
}

const HISTORY = () => path.join(store.HOME, "history.json");

// ─── app ─────────────────────────────────────────────────────────────────────

class App {
    /**
     * @param {{ session: Session, skills: object[], initialPrompt?: string, input?, output? }} opts
     */
    constructor({ session, skills, initialPrompt = "", input, output }) {
        this.session = session;
        this.skills = skills;
        this.initialPrompt = initialPrompt;
        // En Windows la consola no siempre entrega la rueda: se activa con PCAKE_AI_MOUSE=1
        this.mouse = process.env.PCAKE_AI_MOUSE ? process.env.PCAKE_AI_MOUSE === "1" : process.platform !== "win32";
        this.screen = new Screen({ input, output, mouse: this.mouse });
        this.items = this.itemsFromMessages(session.messages);
        this.text = "";
        this.cur = 0;
        this.history = this.loadHistory();
        this.histIdx = -1;
        this.scroll = 0;
        this.lastTotal = 0;
        this.queue = [];
        this.dialog = null;
        this.permission = null;
        this.popupSel = 0;
        this.busy = false;
        this.phase = "";
        this.frame = 0;
        this.flash = null; // mensaje breve en el pie
        this.lastCtrlC = 0;
        this.streamItem = null;
        this.pending = false;
        this.anim = T.animEnabled;
        this.bootAt = Date.now();
        this.ctxHistory = [];
    }

    /** segundos desde que abrió la interfaz */
    get t() {
        return (Date.now() - this.bootAt) / 1000;
    }

    /** acento de la caja: respira en reposo, ondea cuando trabaja */
    accent(i, mode) {
        if (!this.anim) return mode === "warn" ? warn : this.busy ? berry : pink;
        const t = this.t;
        let rgb;
        if (mode === "warn") rgb = fx.breathe(theme.warn, theme.rose, t, 5);
        else if (this.busy) rgb = T.mix(T.hex(theme.pink), T.hex(theme.berry), 0.5 + 0.5 * Math.sin(t * 7 - i * 0.9));
        else rgb = fx.breathe(theme.pink, theme.rose, t, 1.4);
        return (s) => T.fg(rgb, s);
    }

    // ── ciclo de vida ────────────────────────────────────────────────────────

    run() {
        return new Promise((resolve) => {
            this.done = resolve;
            this.screen.on("key", (k) => this.onKey(k));
            this.screen.on("resize", () => this.render());
            this.restore = () => this.screen.stop();
            process.on("exit", this.restore);
            this.screen.start();
            this.bootAt = Date.now();
            this.ticker = setInterval(() => {
                if (this.flash && Date.now() > this.flash.until) this.flash = null;
                if (this.anim) { this.frame++; this.render(); return; }
                if (this.busy || this.permission) { this.frame++; this.render(); }
                else if (!this.flash) this.render();
            }, this.anim ? 50 : 1000);
            this.render();
            if (!this.session.modelRef) this.setFlash("Conecta un proveedor con /connect y elige un modelo con /models", 8000);
            if (this.initialPrompt) this.submitText(this.initialPrompt);
        });
    }

    exit() {
        if (this.exitingAt) return;
        // salida: la pantalla se disuelve con dithering
        if (this.anim && this.screen.started) {
            this.exitingAt = Date.now();
            this.render();
            setTimeout(() => this.finishExit(), 380);
            return;
        }
        this.exitingAt = Date.now();
        this.finishExit();
    }

    finishExit() {
        if (this.session.busy) this.session.abort();
        if (this.session.mc) this.session.mc.close();
        this.session.save();
        clearInterval(this.ticker);
        this.screen.stop();
        process.off("exit", this.restore);
        if (this.session.messages.length) {
            process.stdout.write(`${pink("█▓▒░")} ${muted("conversación guardada ·")} ${white("pcake ai -c")} ${muted("para continuar")}\n`);
        }
        this.done();
    }

    render() {
        if (this.pending) return;
        this.pending = true;
        setImmediate(() => {
            this.pending = false;
            if (!this.screen.started) return;
            const { lines, cursor } = this.compose();
            this.screen.draw(lines, cursor);
        });
    }

    setFlash(text, ms = 3000, kind = "info") {
        this.flash = { text, kind, at: Date.now(), until: Date.now() + ms };
        this.render();
    }

    // ── conversación ─────────────────────────────────────────────────────────

    itemsFromMessages(messages) {
        const items = [];
        const byId = new Map();
        for (const m of messages) {
            for (const b of m.content || []) {
                if (m.role === "user" && b.type === "text") items.push({ type: "user", text: b.text, ver: 0 });
                else if (m.role === "user" && b.type === "tool_result") {
                    const it = byId.get(b.tool_use_id);
                    if (it) it.status = b.is_error ? "error" : "ok";
                } else if (b.type === "text" && b.text) items.push({ type: "assistant", text: b.text, ver: 0 });
                else if (b.type === "tool_use") {
                    const it = { type: "tool", id: b.id, name: b.name, input: b.input, status: "ok", ver: 0 };
                    if (b.name === "todo_write") it.todos = b.input && b.input.todos;
                    byId.set(b.id, it);
                    items.push(it);
                }
            }
        }
        return items;
    }

    push(item) {
        item.ver = 0;
        item.born = Date.now();
        this.items.push(item);
        this.render();
        return item;
    }

    touch(item) {
        item.ver++;
        this.render();
    }

    notice(text, kind = "info") {
        this.streamItem = null;
        return this.push({ type: "notice", text, kind });
    }

    adapter() {
        const findTool = (id, name) =>
            this.items.find((x) => x.type === "tool" && x.id === id) ||
            this.items.find((x) => x.type === "tool" && x.status === "pending" && x.name === name);
        return {
            text: (d) => {
                if (!this.streamItem) this.streamItem = this.push({ type: "assistant", text: "" });
                this.streamItem.text += d;
                this.phase = "escribiendo";
                this.touch(this.streamItem);
            },
            thinking: () => { this.phase = "pensando"; },
            toolStart: ({ id, name }) => {
                this.streamItem = null;
                this.push({ type: "tool", id, name, input: null, status: "pending" });
                this.phase = `preparando ${TOOL_LABEL[name] || name}`;
            },
            toolCall: ({ id, name, input }) => {
                this.streamItem = null;
                const it = findTool(id, name) || this.push({ type: "tool", id, name, status: "pending" });
                it.id = id;
                it.input = input;
                it.status = "running";
                if (name === "todo_write") it.todos = input && input.todos;
                this.phase = `${TOOL_LABEL[name] || name} ${toolTarget(name, input)}`.trim();
                this.touch(it);
            },
            toolResult: (id, r) => {
                const it = this.items.find((x) => x.type === "tool" && x.id === id);
                if (!it) return;
                Object.assign(it, { status: r.status, summary: r.summary, lines: r.lines, model: r.model, doneAt: Date.now() });
                this.ctxHistory.push(this.session.usage.lastInput);
                this.phase = "pensando";
                this.touch(it);
            },
            askPermission: (req) => new Promise((resolve) => {
                this.permission = { req, sel: 0, resolve, reasonMode: false, at: Date.now() };
                this.phase = "esperando tu permiso";
                if (this.screen.output.write) this.screen.output.write("\x07");
                this.render();
            }),
            notice: (t, kind) => this.notice(t, kind),
            turnEnd: () => { this.ctxHistory.push(this.session.usage.lastInput); },
        };
    }

    async sendMessage(text) {
        if (!this.session.modelRef) {
            this.text = text;
            this.cur = text.length;
            this.setFlash("Primero elige un modelo", 4000, "warn");
            await this.cmdModels();
            return;
        }
        this.push({ type: "user", text });
        this.scroll = 0;
        this.busy = true;
        this.busySince = Date.now();
        this.phase = "pensando";
        this.streamItem = null;
        try {
            await this.session.send(text, this.adapter());
        } catch (e) {
            this.notice(e.message || String(e), "error");
            if (e.status === 401) this.notice("Revisa la clave con /connect", "info");
        } finally {
            this.busy = false;
            this.streamItem = null;
            this.phase = "";
            if (this.permission) { this.permission.resolve({ decision: "deny" }); this.permission = null; }
            this.flushMc();
            this.render();
        }
        if (this.queue.length) this.sendMessage(this.queue.shift());
    }

    submitText(raw) {
        const text = raw.trim();
        if (!text) return;
        if (this.history[0] !== text) {
            this.history.unshift(text);
            this.saveHistory();
        }
        this.histIdx = -1;
        if (text.startsWith("/") && !text.includes("\n")) return this.runCommand(text);
        if (this.busy) {
            this.queue.push(text);
            this.setFlash("En cola: se envía cuando termine", 3000);
            return;
        }
        this.sendMessage(text);
    }

    // ── comandos ─────────────────────────────────────────────────────────────

    async runCommand(line) {
        const [nameRaw, ...rest] = line.split(/\s+/);
        const name = ALIASES[nameRaw] || nameRaw;
        const arg = rest.join(" ");
        const blocked = ["/new", "/sessions", "/compact"];
        if (this.busy && blocked.includes(name)) return this.setFlash("Espera a que termine (o esc para interrumpir)", 3000, "warn");
        switch (name) {
            case "/models": return this.cmdModels(null, arg);
            case "/connect": return this.cmdConnect();
            case "/new": return this.cmdNew();
            case "/sessions": return this.cmdSessions();
            case "/skills": return this.cmdSkills();
            case "/effort": return this.cmdEffort();
            case "/compact": return this.cmdCompact();
            case "/ver": return this.cmdView(arg);
            case "/minecraft": return this.cmdMinecraft(arg);
            case "/help": return this.cmdHelp();
            case "/exit": return this.exit();
            default: return this.setFlash(`No existe el comando ${nameRaw}. Prueba /help`, 3000, "warn");
        }
    }

    setModel(ref) {
        this.session.modelRef = ref;
        const cfg = store.config.get();
        store.config.update({ model: ref, recentModels: [ref, ...cfg.recentModels.filter((r) => r !== ref)].slice(0, 6) });
        this.setFlash(`Modelo: ${ref}`, 2500, "ok");
    }

    async cmdModels(onlyProvider = null, filter = "") {
        const usable = providers.allProviders().filter((p) =>
            (onlyProvider ? p.id === onlyProvider : true) && (p.noKey ? !!store.auth.get(p.id) : providers.isConnected(p)));
        if (!usable.length) {
            this.setFlash("No hay proveedores conectados todavía", 3000, "warn");
            return this.cmdConnect();
        }
        const cfg = store.config.get();
        const current = this.session.modelRef;
        const items = [];
        if (!onlyProvider) {
            for (const ref of cfg.recentModels) {
                items.push({ label: ref, value: ref, group: "Recientes", mark: ref === current });
            }
        }
        const dlg = this.openList({
            title: "Modelos",
            items,
            filter,
            loading: true,
            allowCustom: true,
            hint: "escribe para filtrar · proveedor/modelo para uno que no esté",
        });
        let left = usable.length;
        await Promise.all(usable.map(async (p) => {
            try {
                const list = await providers.clientFor(p.id).listModels();
                for (const m of list) {
                    const ref = `${p.id}/${m.id}`;
                    dlg.items.push({ label: m.id, hint: m.name !== m.id ? m.name : "", value: ref, group: p.name, mark: ref === current });
                }
                if (!list.length) dlg.items.push({ label: "sin modelos", disabled: true, group: p.name });
            } catch (e) {
                dlg.items.push({ label: `⚠ ${e.message}`, disabled: true, group: p.name });
                if (p.defaultModel) dlg.items.push({ label: p.defaultModel, value: `${p.id}/${p.defaultModel}`, group: p.name });
            }
            if (--left === 0) dlg.loading = false;
            this.render();
        }));
        const ref = await dlg.promise;
        if (ref) this.setModel(ref);
    }

    async cmdConnect() {
        const items = providers.allProviders().map((p) => {
            const k = providers.resolveKey(p);
            const saved = store.auth.get(p.id);
            const on = p.noKey ? !!saved : !!k;
            return {
                label: `${on ? ok("●") : faint("○")} ${p.name}`,
                hint: on ? (p.noKey ? p.baseURL : `conectado · ${k.source}`) : p.keyHint || p.baseURL || "",
                value: p.id,
                group: p.custom ? "Propios" : "Proveedores",
                on,
            };
        });
        items.push({ label: "+ Otro compatible con OpenAI (URL propia)", value: "__custom", group: "Propios" });
        const id = await this.pick({ title: "Conectar proveedor", items, hint: "las claves se guardan en ~/.pcake/auth.json" });
        if (!id) return;
        if (id === "__custom") return this.connectCustom();
        const p = providers.getProvider(id);
        const item = items.find((x) => x.value === id);

        if (item.on) {
            const act = await this.pick({
                title: p.name,
                items: [
                    { label: "Elegir modelo", value: "models" },
                    ...(p.noKey ? [] : [{ label: "Cambiar la clave", value: "key" }]),
                    { label: "Desconectar", value: "remove" },
                ],
            });
            if (!act) return;
            if (act === "models") return this.cmdModels(id);
            if (act === "remove") {
                store.auth.remove(id);
                return this.setFlash(`${p.name} desconectado`, 2500);
            }
        }
        if (p.noKey) {
            store.auth.set(id, { local: true });
            this.setFlash(`${p.name}: ${p.baseURL}`, 2500, "ok");
            return this.cmdModels(id);
        }
        if (p.kind === "anthropic") {
            const how = await this.pick({
                title: "Anthropic",
                items: [
                    { label: "Pegar una API key", hint: "platform.claude.com", value: "key" },
                    { label: "Usar `ant auth login` o ANTHROPIC_API_KEY", hint: "no guarda ninguna clave", value: "env" },
                ],
            });
            if (!how) return;
            if (how === "env") {
                store.auth.set(id, { env: true });
                return this.cmdModels(id);
            }
        }
        const key = await this.prompt({ title: `${p.name} · API key`, hint: p.keyHint ? `Consíguela en ${p.keyHint}` : "", mask: true, placeholder: "pega la clave y presiona enter" });
        if (!key || !key.trim()) return;
        store.auth.set(id, { key: key.trim() });
        this.setFlash(`Clave de ${p.name} guardada`, 2500, "ok");
        return this.cmdModels(id);
    }

    async connectCustom() {
        const name = await this.prompt({ title: "Proveedor propio · nombre", placeholder: "ej. together" });
        if (!name || !name.trim()) return;
        const baseURL = await this.prompt({ title: `${name} · URL base`, hint: "La URL de la API compatible con OpenAI, terminada en /v1", placeholder: "https://…/v1" });
        if (!baseURL || !/^https?:\/\//.test(baseURL.trim())) return this.setFlash("URL inválida", 3000, "warn");
        const key = await this.prompt({ title: `${name} · API key`, hint: "Déjala vacía si no usa clave", mask: true, placeholder: "(opcional)" });
        if (key === null) return;
        const id = name.trim().toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "custom";
        const cfg = store.config.get();
        store.config.update({ providers: { ...cfg.providers, [id]: { name: name.trim(), baseURL: baseURL.trim().replace(/\/$/, ""), noKey: !key.trim() } } });
        store.auth.set(id, key.trim() ? { key: key.trim() } : { local: true });
        return this.cmdModels(id);
    }

    cmdNew() {
        this.session.save();
        this.session = this.carry(new Session({ cwd: this.session.cwd, modelRef: this.session.modelRef, skills: this.skills, only: this.session.only }));
        this.items = [];
        this.scroll = 0;
        this.setFlash("Nueva conversación", 2000);
    }

    async cmdSessions() {
        const list = store.sessions.list();
        if (!list.length) return this.setFlash("Todavía no hay conversaciones guardadas", 3000);
        const here = this.session.cwd;
        const items = [...list.filter((s) => s.cwd === here), ...list.filter((s) => s.cwd !== here)].map((s) => ({
            label: s.title || "(sin título)",
            hint: `${ago(s.updated)} · ${s.count} msj${s.cwd !== here ? ` · ${path.basename(s.cwd || "")}` : ""}`,
            value: s.id,
            group: s.cwd === here ? "Esta carpeta" : "Otras carpetas",
            mark: s.id === this.session.id,
        }));
        const id = await this.pick({ title: "Conversaciones", items });
        if (!id) return;
        const data = store.sessions.load(id);
        if (!data) return this.setFlash("No se pudo abrir", 3000, "warn");
        this.session.save();
        this.session = this.carry(new Session({ cwd: this.session.cwd, modelRef: data.modelRef || this.session.modelRef, skills: this.skills, only: this.session.only, data }));
        this.items = this.itemsFromMessages(this.session.messages);
        this.scroll = 0;
        if (data.cwd && data.cwd !== here) this.notice(`Esta conversación era de ${data.cwd}; las herramientas trabajan en ${here}.`, "warn");
        this.render();
    }

    /** La nueva sesión hereda lo que vive fuera de la conversación (el puente con Minecraft). */
    carry(next) {
        next.mc = this.session.mc || null;
        return next;
    }

    /** /skills: todas activas a la vez; aquí se enciende o apaga cada una. */
    async cmdSkills() {
        let sel;
        for (;;) {
            const on = new Set(this.session.activeSkills.map((s) => s.name));
            const items = this.skills.map((s) => ({
                label: `${on.has(s.name) ? "●" : "○"} ${s.name}`,
                hint: s.description.slice(0, 80),
                value: s.name,
            }));
            items.push({ label: "+ Agregar carpeta de skills…", value: "__add" });
            items.push({ label: "Listo", value: "__done" });
            const v = await this.pick({ title: `Skills · ${on.size}/${this.skills.length} activas · enter activa/desactiva`, items, sel });
            if (!v || v === "__done") return;
            if (v === "__add") return this.addSkillFolder();
            sel = this.skills.findIndex((s) => s.name === v);
            this.toggleSkill(v, !on.has(v));
        }
    }

    toggleSkill(name, enable) {
        if (this.session.only) this.session.only = null; // --skill solo valía hasta que se tocan las skills
        const off = new Set(store.config.get().disabledSkills || []);
        if (enable) off.delete(name); else off.add(name);
        store.config.update({ disabledSkills: [...off] });
        this.session.refreshSkills();
        if (this.session.messages.length) this.setFlash(`${name} ${enable ? "activada" : "desactivada"}: se aplica desde el siguiente mensaje`, 2500, "ok");
    }

    async addSkillFolder() {
        const p = await this.prompt({ title: "Carpeta de skills", hint: "Una carpeta con SKILL.md, o una que contenga varias", placeholder: "C:/ruta/a/la/skill" });
        if (!p || !p.trim()) return;
        try {
            const found = skillsMod.addPath(p.trim().replace(/^["']|["']$/g, ""));
            this.skills = skillsMod.discover(this.session.cwd);
            this.session.skills = this.skills;
            this.session.refreshSkills();
            this.setFlash(`Skills agregadas: ${found.map((s) => s.name).join(", ")}`, 3000, "ok");
        } catch (e) {
            this.setFlash(e.message, 4000, "warn");
        }
    }

    async cmdEffort() {
        const cur = store.config.get().effort;
        const levels = [["low", "rápido y barato"], ["medium", ""], ["high", "por defecto del modelo"], ["xhigh", "código y agentes"], ["max", "lo máximo"]];
        const items = [{ label: "Predeterminado", hint: "lo decide el modelo", value: "__default", mark: !cur },
            ...levels.map(([l, h]) => ({ label: l, hint: h, value: l, mark: cur === l }))];
        const v = await this.pick({ title: "Esfuerzo (solo modelos de Anthropic)", items });
        if (!v) return;
        store.config.update({ effort: v === "__default" ? null : v });
        this.setFlash(`Esfuerzo: ${v === "__default" ? "predeterminado" : v}`, 2500, "ok");
    }

    async cmdCompact() {
        if (!this.session.messages.length) return this.setFlash("No hay nada que resumir", 2500);
        if (!this.session.modelRef) return this.setFlash("Elige un modelo primero", 2500, "warn");
        this.busy = true;
        this.busySince = Date.now();
        this.phase = "resumiendo";
        const it = this.push({ type: "assistant", text: "" });
        try {
            const summary = await this.session.compact({ text: (d) => { it.text += d; this.touch(it); } });
            this.items = [{ type: "notice", text: "Conversación resumida. Sigue desde aquí.", kind: "ok", ver: 0 }, { type: "assistant", text: summary, ver: 0 }];
        } catch (e) {
            this.notice(e.message, "error");
        } finally {
            this.busy = false;
            this.phase = "";
            this.render();
        }
    }

    /**
     * /minecraft [puerto|off]: abre el puente WebSocket con Minecraft Bedrock.
     * Mientras está activo el agente tiene las herramientas minecraft_* y el
     * chat del juego aparece en la conversación.
     */
    async cmdMinecraft(arg) {
        const a = arg.trim().toLowerCase();
        const s = this.session;
        if (a === "off" || a === "stop" || a === "salir") {
            if (!s.mc) return this.setFlash("Minecraft no estaba activo.", 2500);
            s.mc.close();
            s.mc = null;
            return this.notice("Minecraft desconectado. El agente ya no tiene las herramientas de Minecraft.", "info");
        }
        if (s.mc) {
            return this.notice(s.mc.connected
                ? `Minecraft conectado en el puerto ${s.mc.port} · ${s.mc.seq} eventos. /minecraft off para cerrarlo.`
                : `Esperando a Minecraft: en el juego escribe /connect localhost:${s.mc.port}`, "info");
        }
        const port = /^\d+$/.test(a) ? Number(a) : 8080;
        const { MinecraftBridge } = require("../../mcp/bridge");
        const b = new MinecraftBridge();
        try {
            await b.listen(port);
        } catch (e) {
            return this.notice(`No pude abrir el puerto: ${e.message}`, "error");
        }
        s.mc = b;
        this.mcQueue = [];
        b.on("connect", () => {
            this.mcNotice("Minecraft conectado. El agente ya puede mandar comandos y leer el chat.", "ok");
            b.command('tellraw @a {"rawtext":[{"text":"§d█▓▒░ §fpcake ai §7conectado"}]}').catch(() => {});
        });
        b.on("disconnect", () => this.mcNotice("Minecraft se desconectó.", "warn"));
        b.on("error", (e) => this.mcNotice(`Minecraft: ${e.message}`, "warn"));
        b.on("event", (e) => {
            if (e.name !== "PlayerMessage") return this.render();
            const m = e.body || {};
            if (m.sender === "External" || m.type === "tell" || m.type === "say" || m.type === "title") return; // ecos de nuestros comandos
            this.mcNotice(`${m.sender || "?"}: ${m.message || ""}`, "mc");
        });
        const moved = b.port !== port ? ` (el ${port} estaba ocupado)` : "";
        this.notice(`Minecraft listo en el puerto ${b.port}${moved}. En el juego, con trucos activados, escribe: /connect localhost:${b.port}`, "ok");
    }

    /** Avisos del juego: si el agente está respondiendo, esperan a que termine. */
    mcNotice(text, kind) {
        if (this.busy) { (this.mcQueue || (this.mcQueue = [])).push([text, kind]); return this.render(); }
        this.notice(text, kind);
    }

    flushMc() {
        const q = this.mcQueue || [];
        this.mcQueue = [];
        for (const [text, kind] of q) this.notice(text, kind);
    }

    /** /ver ruta: muestra un modelo sin pasar por el agente */
    cmdView(arg) {
        const file = arg.trim().replace(/^["']|["']$/g, "");
        if (!file) return this.setFlash("Uso: /ver ruta/al/modelo.geo.json (o .bbmodel)", 3500, "warn");
        const abs = path.resolve(this.session.cwd, file);
        try {
            const { loadModel } = require("../model3d/scene");
            const { bounds } = require("../model3d/render");
            const scene = loadModel(abs);
            const b = bounds(scene);
            const tex = scene.textureFile ? path.basename(scene.textureFile) : scene.textures.some(Boolean) ? "textura embebida" : "sin textura";
            const info = `${scene.id} · ${scene.bones} huesos · ${scene.cubes} cubos · ${b.size.map((v) => Math.round(v)).join("×")} px · ${tex}`;
            this.streamItem = null;
            const relPath = path.relative(this.session.cwd, abs);
            const shown = relPath.startsWith("..") || path.isAbsolute(relPath) ? path.basename(abs) : relPath.replace(/\\/g, "/");
            this.push({ type: "tool", id: `ver-${Date.now()}`, name: "view_model", input: { path: file }, status: "ok", summary: `${shown}  ${scene.cubes} cubos`, model: { scene, info }, doneAt: Date.now() });
            this.scroll = 0;
        } catch (e) {
            this.setFlash(`No pude abrir el modelo: ${e.message}`, 4000, "warn");
        }
    }

    /** último modelo del chat (para girarlo con ← →) */
    lastModel() {
        for (let i = this.items.length - 1; i >= 0; i--) {
            const it = this.items[i];
            if (it.type === "tool" && it.model) return it;
        }
        return null;
    }

    modelLines(it, w) {
        const R = require("../model3d/render");
        const pw = Math.max(16, Math.min(w - 4, 64));
        const ph = Math.max(16, Math.min(44, Math.round(pw * 0.72))) & ~1;
        const base = it.model.yaw !== undefined ? it.model.yaw : 35;
        const pitch = it.model.pitch !== undefined ? it.model.pitch : 22;
        let yaw = base, intro = 1;
        if (this.anim) {
            if (!it.spinStart) it.spinStart = it.doneAt || Date.now();
            const age = (Date.now() - it.spinStart) / 1000;
            const e = Math.min(1, age / 2.6);
            // entra con una vuelta rápida que frena, y sigue girando lento para siempre
            yaw = base + age * MODEL_SPIN - 360 * Math.pow(1 - e, 3);
            intro = Math.min(1, age / 0.5);
        }
        // cuadros cacheados cada 2°: tras una vuelta, girar no cuesta nada
        const step = (((Math.round(yaw / 2) * 2) % 360) + 360) % 360;
        const key = `${pw}x${ph}:${pitch}:${step}`;
        const frames = it.model.frames || (it.model.frames = new Map());
        let art = frames.get(key);
        if (!art) {
            if (frames.size > 400) frames.clear();
            art = R.toLines(R.rasterize(it.model.scene, { w: pw, h: ph, yaw: step, pitch }));
            frames.set(key, art);
        }
        const out = art.map((l, i) => "    " + (intro < 1 ? fx.decodeLine(l, intro, i) : l));
        const hint = it === this.lastModel() ? `${pink("←→")} ${muted("girar")}${faint("  ·  ")}` : "";
        out.push("    " + fit(hint + faint(it.model.info || ""), w - 4, { ellipsis: true }).trimEnd());
        return out;
    }

    cmdHelp() {
        const k = (a, b) => `${white(a.padEnd(17))}${muted(b)}`;
        this.openInfo({
            title: "Ayuda",
            lines: [
                pink("Comandos"),
                ...COMMANDS.map(([n, d]) => k(n, d)),
                "",
                pink("Teclas"),
                k("enter", "enviar"),
                k("ctrl+j", "nueva línea (también alt+enter)"),
                k("↑ ↓", "historial"),
                k("esc", "interrumpir al agente"),
                k("pgup pgdn", this.mouse ? "desplazar (o la rueda del mouse)" : "desplazar"),
                ...(this.mouse ? [k("shift+arrastrar", "seleccionar texto")] : []),
                k("ctrl+c", "borrar · dos veces para salir"),
                "",
                pink("Desde la terminal"),
                k("pcake ai -c", "continuar la última conversación"),
                k('pcake ai -p "…"', "sin interfaz, para scripts"),
                k("--add-skill", "registrar una carpeta de skills"),
            ],
        });
    }

    // ── diálogos ─────────────────────────────────────────────────────────────

    openList(opts) {
        const dlg = { kind: "list", filter: "", sel: 0, scroll: 0, openedAt: Date.now(), ...opts };
        dlg.promise = new Promise((resolve) => { dlg.resolve = resolve; });
        // empieza en el elemento marcado
        this.dialog = dlg;
        const marked = this.dialogRows(dlg).filter((r) => r.selectable).findIndex((r) => r.item.mark);
        if (typeof opts.sel === "number") dlg.sel = Math.max(0, opts.sel);
        else {
            dlg.sel = 0;
            if (marked > 0) dlg.sel = marked;
        }
        this.render();
        return dlg;
    }

    pick(opts) {
        return this.openList(opts).promise;
    }

    prompt(opts) {
        const dlg = { kind: "prompt", value: "", openedAt: Date.now(), ...opts };
        this.dialog = dlg;
        this.render();
        return new Promise((resolve) => { dlg.resolve = resolve; });
    }

    openInfo(opts) {
        const dlg = { kind: "info", openedAt: Date.now(), ...opts };
        this.dialog = dlg;
        this.render();
        return new Promise((resolve) => { dlg.resolve = resolve; });
    }

    closeDialog(value) {
        const d = this.dialog;
        this.dialog = null;
        this.render();
        d.resolve(value);
    }

    /** Filas visibles del diálogo de lista: encabezados de grupo + elementos. */
    dialogRows(d) {
        const q = d.filter.toLowerCase();
        let items = d.items.filter((it) => !q || `${it.group || ""} ${T.strip(it.label)} ${it.value || ""} ${it.hint || ""}`.toLowerCase().includes(q));
        if (d.allowCustom && q.includes("/") && !items.some((it) => it.value === d.filter.trim())) {
            items = [{ label: `usar ${d.filter.trim()}`, value: d.filter.trim(), group: "Otro" }, ...items];
        }
        const rows = [];
        let group;
        for (const it of items) {
            if (it.group && it.group !== group) {
                group = it.group;
                rows.push({ header: group });
            }
            rows.push({ item: it, selectable: !it.disabled });
        }
        return rows;
    }

    dialogKey(k) {
        const d = this.dialog;
        if (d.kind === "info") {
            const step = { up: -1, down: 1, pageup: -8, pagedown: 8, wheelup: -3, wheeldown: 3 }[k.name];
            if (!step) return this.closeDialog(true);
            d.scroll = Math.max(0, (d.scroll || 0) + step);
            return this.render();
        }
        if (k.name === "escape" || (k.ctrl && k.name === "c")) return this.closeDialog(null);

        if (d.kind === "prompt") {
            if (k.paste !== undefined) d.value += k.paste.replace(/\n/g, "");
            else if (k.name === "enter") return this.closeDialog(d.value);
            else if (k.name === "backspace") d.value = d.value.slice(0, -1);
            else if (k.ctrl && k.name === "u") d.value = "";
            else if (k.ch && !k.ctrl && !k.meta) d.value += k.ch;
            return this.render();
        }

        const selectable = this.dialogRows(d).filter((r) => r.selectable);
        if (k.name === "up" || (k.ctrl && k.name === "p")) d.sel = Math.max(0, d.sel - 1);
        else if (k.name === "down" || (k.ctrl && k.name === "n")) d.sel = Math.min(selectable.length - 1, d.sel + 1);
        else if (k.name === "pageup") d.sel = Math.max(0, d.sel - 8);
        else if (k.name === "pagedown") d.sel = Math.min(selectable.length - 1, d.sel + 8);
        else if (k.name === "enter" || k.name === "tab") {
            const row = selectable[d.sel];
            if (row) return this.closeDialog(row.item.value);
        } else if (k.name === "backspace") { d.filter = d.filter.slice(0, -1); d.sel = 0; }
        else if (k.paste !== undefined) { d.filter += k.paste.trim(); d.sel = 0; }
        else if (k.ch && !k.ctrl && !k.meta) { d.filter += k.ch; d.sel = 0; }
        this.render();
    }

    // ── permisos ─────────────────────────────────────────────────────────────

    permissionOptions() {
        const req = this.permission.req;
        const opts = [{ label: "Sí", value: "once" }];
        if (req.always && req.key) {
            let label = req.alwaysLabel || "Sí, y no volver a preguntar en esta sesión";
            if (req.key === "write") label = "Sí, todas las ediciones del proyecto en esta sesión";
            else if (req.key.startsWith("read:")) label = "Sí, y no volver a preguntar por esa carpeta";
            opts.push({ label, value: "always" });
        }
        opts.push({ label: "No", value: "deny" });
        opts.push({ label: "No, y decirle qué hacer", value: "reason" });
        return opts;
    }

    permissionKey(k) {
        const opts = this.permissionOptions();
        const p = this.permission;
        let choice = null;
        if (k.name === "up") p.sel = (p.sel + opts.length - 1) % opts.length;
        else if (k.name === "down" || k.name === "tab") p.sel = (p.sel + 1) % opts.length;
        else if (/^[1-9]$/.test(k.name || "") && Number(k.name) <= opts.length) choice = opts[Number(k.name) - 1].value;
        else if (k.name === "enter") choice = opts[p.sel].value;
        else if (k.name === "escape" || (k.ctrl && k.name === "c")) choice = "deny";
        else if (k.name === "y" || k.name === "s") choice = "once";
        else if (k.name === "n") choice = "deny";
        if (!choice) return this.render();
        if (choice === "reason") {
            p.reasonMode = true;
            this.text = "";
            this.cur = 0;
            return this.render();
        }
        this.resolvePermission({ decision: choice });
    }

    resolvePermission(answer) {
        const p = this.permission;
        this.permission = null;
        this.phase = "pensando";
        p.resolve(answer);
        this.render();
    }

    // ── teclado ──────────────────────────────────────────────────────────────

    onKey(k) {
        if (this.dialog && this.dialog.kind === "info" && /^wheel/.test(k.name || "")) return this.dialogKey(k);
        if (k.name === "wheelup") { this.scroll += 3; return this.render(); }
        if (k.name === "wheeldown") { this.scroll = Math.max(0, this.scroll - 3); return this.render(); }
        if (this.dialog) return this.dialogKey(k);
        if (this.permission && !this.permission.reasonMode) return this.permissionKey(k);
        this.editorKey(k);
    }

    popup() {
        if (this.dialog || this.permission || !this.text.startsWith("/") || /\s/.test(this.text)) return null;
        const q = this.text.toLowerCase();
        const list = COMMANDS.filter(([n]) => n.startsWith(q));
        return list.length ? list : null;
    }

    insert(s) {
        this.text = this.text.slice(0, this.cur) + s + this.text.slice(this.cur);
        this.cur += s.length;
        this.popupSel = 0;
    }

    rotateModel(deg) {
        const it = this.lastModel();
        if (!it) return false;
        const cur = it.model.yaw !== undefined ? it.model.yaw : 35;
        it.model.yaw = (cur + deg + 360) % 360;
        this.scroll = 0;
        this.touch(it);
        return true;
    }

    wordLeft() {
        let i = this.cur;
        while (i > 0 && /\s/.test(this.text[i - 1])) i--;
        while (i > 0 && !/\s/.test(this.text[i - 1])) i--;
        return i;
    }

    wordRight() {
        let i = this.cur;
        while (i < this.text.length && /\s/.test(this.text[i])) i++;
        while (i < this.text.length && !/\s/.test(this.text[i])) i++;
        return i;
    }

    editorKey(k) {
        const popup = this.popup();
        const t = this.text;
        const lineStart = t.lastIndexOf("\n", this.cur - 1) + 1;
        let lineEnd = t.indexOf("\n", this.cur);
        if (lineEnd < 0) lineEnd = t.length;

        if (k.paste !== undefined) {
            this.insert(k.paste);
            return this.render();
        }
        if (k.ctrl && k.name === "c") {
            if (this.busy) { this.session.abort(); return this.render(); }
            if (this.permission) { this.permission.reasonMode = false; this.text = ""; this.cur = 0; return this.render(); }
            if (t) { this.text = ""; this.cur = 0; return this.render(); }
            if (Date.now() - this.lastCtrlC < 1500) return this.exit();
            this.lastCtrlC = Date.now();
            return this.setFlash("ctrl+c otra vez para salir", 1500);
        }
        if (k.ctrl && k.name === "d" && !t) return this.exit();
        if (k.ctrl && k.name === "l") { this.screen.invalidate(); return this.render(); }

        switch (k.name) {
            case "enter": {
                if (k.ctrl || k.meta || k.shift) { this.insert("\n"); break; }
                // "\" al final de la línea + enter = salto de línea
                if (t[this.cur - 1] === "\\") { this.text = t.slice(0, this.cur - 1) + t.slice(this.cur); this.cur--; this.insert("\n"); break; }
                if (this.permission && this.permission.reasonMode) {
                    const reason = t.trim();
                    this.text = ""; this.cur = 0;
                    this.resolvePermission({ decision: "deny", reason });
                    return;
                }
                if (popup) {
                    const cmd = popup[Math.min(this.popupSel, popup.length - 1)][0];
                    this.text = ""; this.cur = 0;
                    this.submitText(cmd);
                    break;
                }
                this.text = ""; this.cur = 0;
                this.submitText(t);
                break;
            }
            case "tab":
                if (popup) { this.text = popup[Math.min(this.popupSel, popup.length - 1)][0]; this.cur = this.text.length; }
                break;
            case "escape":
                if (this.busy) this.session.abort();
                else if (popup) { this.text = ""; this.cur = 0; }
                break;
            case "backspace":
                if (k.ctrl || k.meta) { const i = this.wordLeft(); this.text = t.slice(0, i) + t.slice(this.cur); this.cur = i; }
                else if (this.cur > 0) {
                    const n = this.cur >= 2 && /[\udc00-\udfff]/.test(t[this.cur - 1]) ? 2 : 1;
                    this.text = t.slice(0, this.cur - n) + t.slice(this.cur);
                    this.cur -= n;
                }
                this.popupSel = 0;
                break;
            case "delete":
                if (this.cur < t.length) {
                    const n = /[\ud800-\udbff]/.test(t[this.cur]) ? 2 : 1;
                    this.text = t.slice(0, this.cur) + t.slice(this.cur + n);
                }
                break;
            case "left":
                if (!t && this.rotateModel(-20)) break;
                if (k.ctrl || k.meta) this.cur = this.wordLeft();
                else if (this.cur > 0) this.cur -= this.cur >= 2 && /[\udc00-\udfff]/.test(t[this.cur - 1]) ? 2 : 1;
                break;
            case "right":
                if (!t && this.rotateModel(20)) break;
                if (k.ctrl || k.meta) this.cur = this.wordRight();
                else if (this.cur < t.length) this.cur += /[\ud800-\udbff]/.test(t[this.cur]) ? 2 : 1;
                break;
            case "home": this.cur = lineStart; break;
            case "end": this.cur = lineEnd; break;
            case "pageup": this.scroll += Math.max(3, this.paneH - 3); break;
            case "pagedown": this.scroll = Math.max(0, this.scroll - Math.max(3, this.paneH - 3)); break;
            case "up":
            case "down": {
                const dir = k.name === "up" ? -1 : 1;
                if (popup) { this.popupSel = (this.popupSel + dir + popup.length) % popup.length; break; }
                if (k.ctrl) { this.scroll = Math.max(0, this.scroll - dir * 3); break; }
                const lay = this.inputLayout(this.inputW || 60);
                const row = lay.cursorRow + dir;
                if (row >= 0 && row < lay.rows.length) { this.cur = lay.indexAt(row, lay.cursorCol); break; }
                // historial
                if (dir < 0 && this.histIdx < this.history.length - 1) {
                    if (this.histIdx === -1) this.draft = t;
                    this.histIdx++;
                    this.text = this.history[this.histIdx];
                    this.cur = this.text.length;
                } else if (dir > 0 && this.histIdx >= 0) {
                    this.histIdx--;
                    this.text = this.histIdx === -1 ? this.draft || "" : this.history[this.histIdx];
                    this.cur = this.text.length;
                }
                break;
            }
            default:
                if (k.ctrl) {
                    if (k.name === "a") this.cur = lineStart;
                    else if (k.name === "e") this.cur = lineEnd;
                    else if (k.name === "u") {
                        // al inicio de una línea borra el salto anterior
                        const from = this.cur === lineStart && lineStart > 0 ? lineStart - 1 : lineStart;
                        this.text = t.slice(0, from) + t.slice(this.cur);
                        this.cur = from;
                    }
                    else if (k.name === "k") this.text = t.slice(0, this.cur) + t.slice(lineEnd);
                    else if (k.name === "w") { const i = this.wordLeft(); this.text = t.slice(0, i) + t.slice(this.cur); this.cur = i; }
                } else if (k.ch && !k.meta) {
                    this.insert(k.ch);
                    this.histIdx = -1;
                }
        }
        this.render();
    }

    loadHistory() {
        try { return JSON.parse(fs.readFileSync(HISTORY(), "utf8")).slice(0, 200); } catch { return []; }
    }

    saveHistory() {
        try {
            store.ensureHome();
            fs.writeFileSync(HISTORY(), JSON.stringify(this.history.slice(0, 200)));
        } catch { /* sin historial, no pasa nada */ }
    }

    // ── dibujo ───────────────────────────────────────────────────────────────

    /** Distribuye el texto de entrada en filas de ancho w (corte por caracteres). */
    inputLayout(w) {
        const rows = [{ start: 0, text: "", cols: [] }];
        let col = 0, cursorRow = 0, cursorCol = 0;
        const t = this.text;
        for (let i = 0; i <= t.length; i++) {
            if (i === this.cur) { cursorRow = rows.length - 1; cursorCol = col; }
            if (i === t.length) break;
            const ch = String.fromCodePoint(t.codePointAt(i));
            if (ch === "\n") {
                rows.push({ start: i + 1, text: "", cols: [] });
                col = 0;
                continue;
            }
            const cw = width(ch);
            if (col + cw > w) {
                rows.push({ start: i, text: "", cols: [] });
                col = 0;
                if (i === this.cur) { cursorRow = rows.length - 1; cursorCol = 0; }
            }
            const r = rows[rows.length - 1];
            r.cols.push({ i, col });
            r.text += ch;
            col += cw;
            if (ch.length === 2) i++;
        }
        const indexAt = (row, wantCol) => {
            const r = rows[row];
            const hit = r.cols.find((x) => x.col >= wantCol);
            if (hit) return hit.i;
            const next = rows[row + 1];
            // fin de la fila: antes del salto de línea o del corte
            return next ? (t[next.start - 1] === "\n" ? next.start - 1 : next.start) : t.length;
        };
        return { rows, cursorRow, cursorCol, indexAt };
    }

    renderItem(it, w) {
        if (it.cache && it.cache.w === w && it.cache.ver === it.ver && it.status !== "running" && it.status !== "pending" && !(it.doneAt && Date.now() - it.doneAt < 450) && !(it.model && (this.anim || it.cache.model !== this.lastModel()))) return it.cache.lines;
        let lines = [];
        if (it.type === "user") {
            lines = wrap(it.text, w - 2).map((l) => pink("▌ ") + white(l));
        } else if (it.type === "assistant") {
            lines = md.render(it.text, w);
        } else if (it.type === "notice") {
            const icon = { error: err("✗"), warn: warn("▲"), ok: ok("✓"), info: info("·"), mc: ok("▣") }[it.kind] || info("·");
            const paint = { error: err, warn, ok: muted, info: muted, mc: white }[it.kind] || muted;
            lines = wrap(it.text, w - 2).map((l, i) => (i === 0 ? icon : " ") + " " + paint(l));
        } else if (it.type === "tool") {
            lines = this.renderTool(it, w);
        }
        it.cache = { w, ver: it.ver, lines, model: it.model ? this.lastModel() : undefined };
        return lines;
    }

    renderTool(it, w) {
        const label = TOOL_LABEL[it.name] || it.name;
        const since = it.doneAt ? (Date.now() - it.doneAt) / 1000 : 9;
        const flashing = this.anim && since < 0.42;
        const spin = ["░", "▒", "▓", "█", "▓", "▒"][this.frame % 6];
        let icon = {
            pending: pink(spin),
            running: pink(spin),
            ok: ok("✓"),
            error: err("✗"),
            denied: warn("×"),
        }[it.status] || muted("◆");
        // al terminar, el ícono se "condensa": ░ ▒ ▓ █ → ✓
        if (flashing) {
            const paint = it.status === "ok" ? ok : it.status === "error" ? err : warn;
            icon = since < 0.3 ? paint(D.SHADES[1 + Math.min(3, Math.floor(since / 0.075))]) : icon;
        }
        const target = it.summary || toolTarget(it.name, it.input) || (it.status === "pending" ? "…" : "");
        const name = flashing ? fx.shimmer(label, since * 6, [theme.white, theme.ok, theme.white], { speed: 9 }) : bold(white(label));
        let head = `${icon} ${name} ${it.status === "error" ? err(target) : muted(target)}`;
        if ((it.status === "running" || it.status === "pending") && this.anim) head += "  " + plasma(this.frame, 0.7, 6);
        const lines = [fit(head, w, { ellipsis: true }).replace(/ +$/, "")];
        if (it.name === "todo_write" && it.todos) {
            for (const td of it.todos) {
                const mark = td.status === "completed" ? ok("✓") : td.status === "in_progress" ? pink("◐") : faint("○");
                const text = td.status === "completed" ? faint(td.content) : td.status === "in_progress" ? white(td.content) : muted(td.content);
                wrap(text, w - 6).forEach((l, i) => lines.push(`  ${i === 0 ? mark : " "} ${l}`));
            }
        }
        for (const l of it.lines || []) {
            const color = l.startsWith("+ ") ? ok : l.startsWith("- ") ? err : muted;
            lines.push(fit(`    ${color(l)}`, w, { ellipsis: true }).replace(/ +$/, ""));
        }
        if (it.name === "view_model") {
            // conversaciones guardadas: se vuelve a cargar desde el archivo
            if (!it.model && !it.modelTried && it.status === "ok" && it.input && it.input.path) {
                it.modelTried = true;
                try {
                    const { loadModel } = require("../model3d/scene");
                    const res = (p) => (p ? path.resolve(this.session.cwd, p) : undefined);
                    it.model = { scene: loadModel(res(it.input.path), { texture: res(it.input.texture), geometry: it.input.geometry }), yaw: it.input.yaw, pitch: it.input.pitch, info: it.input.path };
                } catch { /* el archivo ya no existe */ }
            }
            if (it.model) lines.push(...this.modelLines(it, w));
        }
        return lines;
    }

    conversationLines(w) {
        const out = [];
        let prev = null;
        const now = Date.now();
        for (const it of this.items) {
            let lines = this.renderItem(it, w);
            if (!lines.length) continue;
            if (prev && !(prev.type === "tool" && it.type === "tool")) out.push("");
            // lo nuevo entra "decodificándose" de izquierda a derecha
            if (this.anim && it.born && now - it.born < 380) {
                const e = (now - it.born) / 380;
                lines = lines.map((l, i) => fx.decodeLine(l, e, out.length + i, (x) => (x / w) * 0.45));
            }
            // cursor de escritura al final del texto que llega
            if (it === this.streamItem && this.busy && this.anim) {
                lines = [...lines];
                const last = lines.length - 1;
                lines[last] = lines[last] + " " + plasma(this.frame, 1, 2);
            }
            out.push(...lines);
            prev = it;
        }
        // "pensando": plasma + texto que brilla
        const working = this.items.some((x) => x.type === "tool" && (x.status === "running" || x.status === "pending"));
        if (this.busy && !this.streamItem && !working && !this.permission) {
            out.push("");
            const label = this.phase || "pensando";
            out.push(this.anim
                ? `${plasma(this.frame, 0.9, 10)}  ${fx.shimmer(label + "…", this.t, [theme.white, theme.pink, theme.berry], { speed: 5 })}`
                : muted(`${label}…`));
        }
        return out;
    }

    welcomeLines(w, h) {
        const t = this.t;
        const intro = this.anim ? Math.min(1, t / 1.2) : 1;
        const scale = w >= 66 && h >= 24 ? 2 : 1;
        const art = fx.wordmarkArt(scale, this.anim ? t : 0, intro);
        const later = (delay) => (this.anim ? Math.max(0, Math.min(1, (t - delay) / 0.5)) : 1);
        const cfg = store.config.get();
        const ref = this.session.modelRef;
        const act = this.session.activeSkills;
        const row = (k, v) => `${muted(k.padEnd(8))}${v}`;
        const info = [
            row("modelo", ref ? white(ref) : warn("ninguno · /connect")),
            row("skills", act.length ? white(act.length <= 3 ? act.map((s) => s.name).join(", ") : `${act.length} activas`) : faint("ninguna · /skills")),
            ...(cfg.effort ? [row("esfuerzo", white(cfg.effort))] : []),
        ];
        const infoW = Math.max(...info.map(width));
        const tagline = `${this.anim ? fx.shimmer("ai", t, [theme.white, theme.pink, theme.rose], { speed: 3 }) : pink("ai")} ${muted("· el agente de tus addons")}`;
        const block = [
            ...art,
            fx.decodeLine(tagline, later(0.7), 0),
            "",
            ...info.map((l, i) => fx.decodeLine(fit(l, infoW), later(0.9 + i * 0.12), i)),
            "",
            fx.decodeLine(faint("/models  /connect  /skills  /help"), later(1.3), 9),
        ];
        const top = Math.max(0, Math.floor((h - block.length) / 2.4));
        // fondo de estrellas que titilan, con el bloque centrado encima
        const out = [];
        for (let r = 0; r < h; r++) {
            const base = this.anim ? fx.starfield(w, r, t) : "";
            const line = block[r - top];
            if (line === undefined || line === "") { out.push(base); continue; }
            const x = Math.max(0, Math.floor((w - width(line)) / 2));
            out.push(this.anim ? overlay(base, line, x) : " ".repeat(x) + line);
        }
        return out;
    }

    sidebarLines(w) {
        const s = this.session;
        const out = [];
        const sec = (t) => { if (out.length) out.push(""); out.push(`${T.gradient("█▓▒░", [theme.pink, theme.plum])} ${bold(white(t))}`); };
        sec("Conversación");
        wrap(s.title || "nueva", w).slice(0, 2).forEach((l) => out.push(muted(l)));
        sec("Contexto");
        out.push(`${white(fmtK(s.usage.lastInput))} ${muted("tokens")}`);
        out.push(faint(`${fmtK(s.usage.input)} entrada · ${fmtK(s.usage.output)} salida`));
        if (this.ctxHistory.length > 2) out.push(fx.sparkline(this.ctxHistory, w));
        sec("Modelo");
        const ref = providers.parseModelRef(s.modelRef);
        if (ref) {
            const p = providers.getProvider(ref.providerId);
            out.push(muted(p ? p.name : ref.providerId));
            wrap(ref.model, w).forEach((l) => out.push(white(l)));
        } else out.push(warn("ninguno"));
        const effort = store.config.get().effort;
        if (effort) out.push(faint(`esfuerzo ${effort}`));
        sec(`Skills ${s.activeSkills.length}/${s.skills.length}`);
        if (!s.skills.length) out.push(faint("ninguna · /skills"));
        for (const sk of s.skills) {
            const on = s.activeSkills.includes(sk);
            out.push(`${on ? ok("●") : faint("○")} ${fit(on ? white(sk.name) : faint(sk.name), w - 2, { ellipsis: true })}`);
        }
        if (s.mc) {
            sec("Minecraft");
            out.push(s.mc.connected ? `${ok("●")} ${white("conectado")}` : `${faint("○")} ${muted("esperando al juego")}`);
            if (!s.mc.connected) out.push(faint(`/connect localhost:${s.mc.port}`));
            else out.push(faint(`${s.mc.seq} eventos`));
        }
        if (s.todos.length) {
            sec(`Tareas ${s.todos.filter((t) => t.status === "completed").length}/${s.todos.length}`);
            for (const td of s.todos) {
                const mark = td.status === "completed" ? ok("✓") : td.status === "in_progress" ? pink("◐") : faint("○");
                const paint = td.status === "completed" ? faint : td.status === "in_progress" ? white : muted;
                wrap(td.content, w - 2).slice(0, 3).forEach((l, i) => out.push(`${i === 0 ? mark : " "} ${paint(l)}`));
            }
        }
        if (s.files.size) {
            sec("Archivos");
            for (const [f, kind] of [...s.files].slice(-12)) {
                out.push(`${kind === "A" ? ok("+") : warn("~")} ${fit(muted(f), w - 2, { ellipsis: true })}`);
            }
        }
        return out;
    }

    compose() {
        const W = this.screen.cols, H = this.screen.rows;
        const lines = [];
        let cursor = null;

        // ── cabecera
        const ref = this.session.modelRef || "sin modelo";
        const t = this.t;
        const title = this.anim
            ? fx.shimmer(" █▓▒░ pcake ai", t, [theme.white, theme.pink, theme.rose, theme.berry], { speed: this.busy ? 7 : 1.6, spread: 0.32 })
            : T.gradient(" █▓▒░ pcake ai", [theme.pink, theme.rose]);
        const mcTag = this.session.mc ? `${faint(" · ")}${this.session.mc.connected ? ok("mc ●") : faint("mc ○")}` : "";
        const left = `${title}${faint(" · ")}${muted(skillsLabel(this.session))}${faint(" · ")}${this.session.modelRef ? muted(ref) : warn(ref)}${mcTag}`;
        const right = muted(`${path.basename(this.session.cwd)} `);
        lines.push(width(left) + width(right) + 1 < W ? left + " ".repeat(W - width(left) - width(right)) + right : fit(left, W));
        lines.push(this.anim ? fx.flowRule(W, this.busy ? t : t * 0.22, this.busy ? 1 : 0.32) : D.rule(W, [theme.berry, theme.plum, theme.deep], "out"));

        // ── abajo: permiso o entrada + pie
        const bottom = [];
        const boxW = W - 2;
        let boxRow = 0;
        const box = (s, accent) => " " + bg(BG_BOX, fit((accent || this.accent(boxRow++))("▌") + " " + s, boxW));
        const W8 = () => this.accent(boxRow++, "warn");
        let inputCursor = null;

        if (this.permission && !this.permission.reasonMode) {
            const { req, sel } = this.permission;
            const head = this.anim ? fx.shimmer("▲ permiso", t, [theme.warn, theme.white, theme.warn], { speed: 5 }) : warn("▲ permiso");
            bottom.push(box(`${head} ${faint("·")} ${white(req.title)}`, W8()));
            for (const l of (req.detail ? [].concat(req.detail) : []).slice(0, 12)) {
                const color = l.startsWith("+ ") ? ok : l.startsWith("- ") ? err : muted;
                bottom.push(box(`  ${color(fit(l, boxW - 6, { ellipsis: true }))}`, W8()));
            }
            if (req.warn) bottom.push(box(`  ${warn("! " + req.warn)}`, W8()));
            bottom.push(box("", W8()));
            this.permissionOptions().forEach((o, i) => {
                const on = i === sel;
                const label = `${i + 1}  ${o.label}`;
                bottom.push(box(`${on ? pink("❯") : " "} ${on ? bg(BG_SEL, white(` ${label} `)) : muted(` ${label} `)}`, W8()));
            });
            // el panel entra decodificándose
            if (this.anim && this.permission.at) {
                const e = Math.min(1, (Date.now() - this.permission.at) / 300);
                for (let i = 0; i < bottom.length; i++) bottom[i] = fx.decodeLine(bottom[i], e, i, (x) => (x / W) * 0.4);
            }
        } else {
            const innerW = boxW - 4;
            this.inputW = innerW;
            const lay = this.inputLayout(innerW);
            const maxRows = Math.min(8, Math.max(1, Math.floor(H / 4)));
            const first = Math.max(0, Math.min(lay.cursorRow - maxRows + 1, lay.rows.length - maxRows));
            const visible = lay.rows.slice(first, first + maxRows);
            const reason = this.permission && this.permission.reasonMode;
            if (reason) bottom.push(box(warn("Dile qué hacer en vez de eso · enter envía · vacío = solo negar"), W8()));
            const placeholder = reason ? "" : !this.session.modelRef ? "Primero conecta un modelo: /connect" : this.busy ? "Escribe para poner en cola…" : "Pídele algo a tu addon…  (/ para comandos)";
            visible.forEach((r, i) => {
                const acc = reason ? W8() : this.accent(boxRow++);
                const prefix = i === 0 && first === 0 ? acc("❯ ") : "  ";
                const content = !this.text && i === 0 ? faint(placeholder) : white(r.text);
                bottom.push(box(prefix + content, acc));
            });
            inputCursor = { row: lay.cursorRow - first, col: 1 + 2 + 2 + lay.cursorCol };
            // línea de estado dentro de la caja
            const meta = [this.session.modelRef ? muted(this.session.modelRef) : warn("sin modelo"), faint(skillsLabel(this.session))].filter(Boolean).join(faint(" · "));
            const ctx = W < SIDEBAR_MIN && this.session.usage.lastInput ? faint(`${fmtK(this.session.usage.lastInput)} ctx `) : "";
            bottom.push(box(fit(meta, innerW + 2 - width(ctx)) + ctx, reason ? W8() : undefined));
        }

        // pie
        let status;
        if (this.flash && !(this.busy && (this.flash.kind === "info" || this.flash.kind === "ok"))) {
            const paint = { ok, warn, info: muted, error: err }[this.flash.kind] || muted;
            status = fx.decodeLine(` ${paint(this.flash.text)}`, this.anim ? Math.min(1, (Date.now() - this.flash.at) / 260) : 1, H - 1, (x) => x / 80);
        } else if (this.busy) {
            const secs = Math.floor((Date.now() - this.busySince) / 1000);
            const phase = fit(this.phase || "trabajando", 32, { ellipsis: true }).trim();
            status = ` ${plasma(this.frame, 1, 8)} ${this.anim ? fx.shimmer(phase, t, [theme.white, theme.pink, theme.rose], { speed: 6 }) : white(phase)} ${faint(`· ${secs}s · esc interrumpe`)}${this.queue.length ? warn(` · ${this.queue.length} en cola`) : ""}`;
        } else {
            status = ` ${this.anim ? T.fg(fx.breathe(theme.ok, "#2C6E58", t, 1.8), "●") : ok("●")} ${muted("listo")}`;
        }
        const hints = this.permission && !this.permission.reasonMode
            ? faint("↑↓ elegir · enter · 1-4 · esc no ")
            : faint(W >= 90 ? "enter enviar · ctrl+j línea · / comandos · pgup/pgdn " : "/help ");
        const footer = width(status) + width(hints) < W ? status + " ".repeat(W - width(status) - width(hints)) + hints : fit(status, W);

        // una fila libre entre la conversación y la caja de entrada
        const GAP = H >= 16 ? 1 : 0;
        const paneH = Math.max(1, H - 2 - bottom.length - 1 - GAP);
        this.paneH = paneH;

        // ── conversación (+ barra lateral)
        const side = W >= SIDEBAR_MIN;
        const mainW = side ? W - SIDEBAR_W - 3 : W;
        const textW = mainW - 4;
        let conv = this.items.length ? this.conversationLines(textW) : this.welcomeLines(textW, paneH);
        const total = conv.length;
        if (this.scroll > 0 && total > this.lastTotal) this.scroll += total - this.lastTotal;
        this.lastTotal = total;
        const maxScroll = Math.max(0, total - paneH);
        this.scroll = Math.min(this.scroll, maxScroll);
        const end = total - this.scroll;
        let view = conv.slice(Math.max(0, end - paneH), end);
        // pegado abajo cuando es corto
        if (this.items.length && view.length < paneH) view = [...Array(paneH - view.length).fill(""), ...view];

        const sideLines = side ? this.sidebarLines(SIDEBAR_W - 2) : [];
        for (let r = 0; r < paneH; r++) {
            let row = "  " + fit(view[r] || "", textW, { ellipsis: false }) + "  ";
            if (side) row += faint("│") + " " + fit(sideLines[r] || "", SIDEBAR_W, { ellipsis: true }) + " ";
            lines.push(row);
        }
        if (this.scroll > 0) {
            const tag = info(` ↓ ${this.scroll} líneas más abajo · pgdn `);
            lines[2 + paneH - 1] = overlay(lines[2 + paneH - 1], tag, Math.max(0, mainW - width(tag) - 2));
        }

        // menú de comandos
        const popup = this.popup();
        if (popup) {
            const pw = Math.min(56, W - 4);
            const rowsP = popup.map(([n, d], i) => {
                const on = i === Math.min(this.popupSel, popup.length - 1);
                const s = ` ${on ? pink("❯") : " "} ${on ? white(n.padEnd(11)) : rose(n.padEnd(11))}${muted(d)}`;
                return bg(on ? BG_SEL : BG_DLG, fit(s, pw));
            });
            rowsP.forEach((s, i) => {
                const y = 2 + paneH - rowsP.length + i;
                if (y >= 2) lines[y] = overlay(lines[y], s, 2);
            });
        }

        for (let g = 0; g < GAP; g++) lines.push("");
        const bottomTop = lines.length;
        lines.push(...bottom);
        lines.push(footer);
        if (inputCursor && !this.dialog) cursor = { row: bottomTop + inputCursor.row + (this.permission && this.permission.reasonMode ? 1 : 0), col: inputCursor.col };

        // diálogo encima de todo
        if (this.dialog) cursor = this.drawDialog(lines, W, H);

        // arranque: toda la pantalla se decodifica en diagonal
        if (this.anim && t < 0.75) {
            const e = t / 0.75;
            for (let y = 0; y < lines.length; y++) lines[y] = fx.decodeLine(lines[y], e, y, (x) => (x / W) * 0.3 + (y / H) * 0.15);
        }
        // salida: se disuelve al revés
        if (this.exitingAt) {
            const e = Math.max(0, 1 - (Date.now() - this.exitingAt) / 340);
            for (let y = 0; y < lines.length; y++) lines[y] = fx.decodeLine(lines[y], e, y, (x) => ((W - x) / W) * 0.3);
            cursor = null;
        }
        return { lines, cursor };
    }

    drawDialog(lines, W, H) {
        const d = this.dialog;
        const bw = Math.min(d.width || 72, W - 4);
        const inner = bw - 4;
        const body = [];
        let cursorAt = null; // { line, col }

        if (d.kind === "list") {
            const rows = this.dialogRows(d);
            cursorAt = { line: 0, col: 4 + width(d.filter) };
            body.push(pink("› ") + (d.filter ? white(d.filter) : faint(d.hint ? "" : "filtrar…")));
            body.push(faint("─".repeat(inner)));
            const maxRows = Math.max(3, Math.min(rows.length || 1, H - 10));
            const selectable = rows.filter((r) => r.selectable);
            d.sel = Math.max(0, Math.min(d.sel, selectable.length - 1));
            const selRow = rows.indexOf(selectable[d.sel]);
            if (selRow >= 0) {
                if (selRow < d.scroll) d.scroll = Math.max(0, selRow - 1);
                if (selRow >= d.scroll + maxRows) d.scroll = selRow - maxRows + 1;
            }
            d.scroll = Math.max(0, Math.min(d.scroll, Math.max(0, rows.length - maxRows)));
            const vis = rows.slice(d.scroll, d.scroll + maxRows);
            if (!rows.length) body.push(faint(d.loading ? "cargando…" : "nada coincide"));
            for (const r of vis) {
                if (r.header) { body.push(pink(`▒░ ${r.header}`)); continue; }
                const on = r === selectable[d.sel];
                const it = r.item;
                const mark = it.mark ? ok(" ●") : "";
                const labelW = width(it.label) + width(mark);
                const hintW = Math.max(0, inner - 2 - labelW - 2);
                const hint = it.hint && hintW > 3 ? "  " + faint(fit(it.hint, hintW, { ellipsis: true }).trimEnd()) : "";
                const text = it.disabled ? muted(it.label) : on ? white(it.label) : rose(it.label);
                const line = `${on ? pink("❯ ") : "  "}${text}${mark}${hint}`;
                body.push(on ? { sel: true, text: line } : line);
            }
            if (d.loading && rows.length) body.push(faint("cargando más…"));
        } else if (d.kind === "prompt") {
            if (d.hint) wrap(d.hint, inner).forEach((l) => body.push(muted(l)));
            if (d.hint) body.push("");
            const shown = d.mask ? "•".repeat(Math.min(d.value.length, inner - 2)) : d.value;
            const visible = width(shown) > inner - 2 ? slice(shown, width(shown) - (inner - 2)) : shown;
            cursorAt = { line: body.length, col: 2 + width(visible) };
            body.push(d.value ? white(visible) : faint(d.placeholder || ""));
        } else {
            const all = d.lines.flatMap((l) => wrap(l, inner));
            const maxBody = Math.max(3, H - 6);
            d.scroll = Math.min(d.scroll || 0, Math.max(0, all.length - maxBody));
            d.overflow = all.length > maxBody;
            body.push(...all.slice(d.scroll, d.scroll + maxBody));
        }

        const foot = d.kind === "list" ? "↑↓ · enter elegir · esc cerrar" : d.kind === "prompt" ? "enter aceptar · esc cancelar" : d.overflow ? "↑↓ desplazar · otra tecla cierra" : "cualquier tecla para cerrar";
        const title = ` ${d.title} `;
        const topB = faint("╭─") + pink(bold(title)) + faint("─".repeat(Math.max(0, bw - 3 - width(title))) + "╮");
        const subtitle = d.kind === "list" && d.hint ? [faint(fit(d.hint, inner, { ellipsis: true }))] : [];
        const all = [...subtitle, ...body];
        const boxLines = [topB];
        for (const l of all) {
            const sel = typeof l === "object";
            const content = fit(sel ? l.text : l, inner, { ellipsis: true });
            boxLines.push(faint("│") + bg(sel ? BG_SEL : BG_DLG, " " + content + " ") + faint("│"));
        }
        const footS = ` ${foot} `;
        boxLines.push(faint("╰" + "─".repeat(Math.max(0, bw - 3 - width(footS)))) + faint(footS) + faint("─╯"));

        const x = Math.floor((W - bw) / 2);
        const y = Math.max(2, Math.floor((H - boxLines.length) / 3));
        // se abre desde el centro hacia los lados
        if (this.anim && d.openedAt) {
            const e = Math.min(1, (Date.now() - d.openedAt) / 240);
            if (e < 1) for (let i = 0; i < boxLines.length; i++) boxLines[i] = fx.decodeLine(boxLines[i], e, i, (cx) => (Math.abs(cx - bw / 2) / bw) * 0.7);
        }
        boxLines.forEach((l, i) => {
            if (y + i < lines.length) lines[y + i] = overlay(lines[y + i], l, x);
        });
        if (!cursorAt) return null;
        return { row: y + 1 + subtitle.length + cursorAt.line, col: x + 1 + cursorAt.col - 1 };
    }
}

module.exports = { App };
