/**
 * agent.js — sesión y loop del agente.
 *
 *   usuario → modelo → (herramientas → modelo)* → respuesta
 *
 * La interfaz se conecta con un objeto `ui`:
 *   ui.text(delta)                 texto del modelo, en vivo
 *   ui.thinking()                  el modelo está razonando
 *   ui.toolStart({id, name})       empieza a pedir una herramienta
 *   ui.toolCall(call)              va a ejecutarla: { id, name, input }
 *   ui.toolResult(id, result)      { status: ok|error|denied, summary, lines }
 *   ui.askPermission(req)          → Promise<{ decision: "once"|"always"|"deny", reason? }>
 *   ui.turnEnd({ usage, stopReason })
 *   ui.notice(text, kind)
 */

const crypto = require("crypto");
const providers = require("./providers");
const store = require("./store");
const { tools, validate, ToolError } = require("./tools");
const { buildSystemPrompt } = require("./prompt");
const { Permissions } = require("./permissions");

const MAX_STEPS = 80; // vueltas modelo↔herramientas por mensaje

class Session {
    /**
     * @param {{ cwd: string, modelRef: string|null, skills: object[], only?: string[]|null, data?: object }} opts
     *   only: usar solo estas skills (pcake ai --skill a,b); si no, todas menos las apagadas en /skills
     */
    constructor({ cwd, modelRef, skills, only = null, data }) {
        this.cwd = cwd;
        this.skills = skills;
        this.modelRef = modelRef;
        this.id = (data && data.id) || `${Date.now().toString(36)}-${crypto.randomBytes(3).toString("hex")}`;
        this.title = (data && data.title) || null;
        this.messages = (data && data.messages) || [];
        this.todos = (data && data.todos) || [];
        this.files = new Map((data && data.files) || []); // ruta → A|M
        this.usage = (data && data.usage) || { input: 0, output: 0, lastInput: 0 };
        this.readFiles = new Map();
        this.controller = null;
        this.busy = false;
        this.only = only;
        this.refreshSkills();
    }

    /** Todas las skills están activas a la vez, salvo las apagadas en /skills. */
    refreshSkills() {
        const off = new Set(store.config.get().disabledSkills || []);
        this.activeSkills = this.only
            ? this.skills.filter((s) => this.only.includes(s.name))
            : this.skills.filter((s) => !off.has(s.name));
        // las reglas de permisos de TODAS las skills se respetan, también las apagadas
        this.perms = new Permissions({ cwd: this.cwd, skills: this.skills });
        this.system = buildSystemPrompt({ cwd: this.cwd, skills: this.activeSkills });
    }

    touch(file, kind) {
        if (!this.files.has(file) || kind === "A") this.files.set(file, this.files.get(file) === "A" ? "A" : kind);
    }

    get model() {
        return providers.parseModelRef(this.modelRef);
    }

    save() {
        if (!this.messages.length) return;
        store.sessions.save({
            id: this.id,
            title: this.title,
            cwd: this.cwd,
            modelRef: this.modelRef,
            skills: this.activeSkills.map((s) => s.name),
            updated: Date.now(),
            messages: this.messages,
            todos: this.todos,
            files: [...this.files],
            usage: this.usage,
        });
    }

    abort() {
        if (this.controller) this.controller.abort();
    }

    /** Envía un mensaje del usuario y corre el loop hasta que el modelo termina. */
    async send(text, ui) {
        const ref = this.model;
        if (!ref) throw new Error("No hay modelo elegido. Usa /models.");
        const provider = providers.getProvider(ref.providerId);
        if (!provider) throw new Error(`Proveedor desconocido: ${ref.providerId}`);
        const client = providers.clientFor(ref.providerId);
        const effort = provider.kind === "anthropic" ? store.config.get().effort : null;

        if (!this.title) this.title = text.replace(/\s+/g, " ").slice(0, 60);
        this.messages.push({ role: "user", content: [{ type: "text", text }] });

        this.busy = true;
        this.controller = new AbortController();
        const signal = this.controller.signal;
        const ctx = {
            cwd: this.cwd, perms: this.perms, session: this, signal,
            skills: this.skills, imagesOk: provider.kind === "anthropic",
        };
        // herramientas activas (las de Minecraft solo con /minecraft); se recalcula en cada paso
        const activeTools = () => tools.filter((t) => !t.when || t.when(this)).map(({ name, description, input_schema }) => ({ name, description, input_schema }));

        try {
            for (let step = 0; step < MAX_STEPS; step++) {
                // Al cambiar de proveedor, los bloques de razonamiento de otro no sirven
                const messages = provider.kind === "anthropic" ? this.messages
                    : this.messages.map((m) => ({ ...m, content: Array.isArray(m.content) ? m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") : m.content }));

                const res = await client.stream(
                    { model: ref.model, system: this.system, messages, tools: activeTools(), effort, signal },
                    { text: (d) => ui.text(d), thinking: () => ui.thinking && ui.thinking(), toolStart: (t) => ui.toolStart && ui.toolStart(t) },
                );
                this.usage.input += res.usage.input;
                this.usage.output += res.usage.output;
                this.usage.lastInput = res.usage.input;

                const content = res.content.filter((b) => !(b.type === "text" && !b.text));
                if (content.length) this.messages.push({ role: "assistant", content });

                if (res.stopReason === "refusal") {
                    ui.notice("El modelo rechazó continuar con esta petición.", "warn");
                    break;
                }
                if (res.stopReason === "pause_turn") continue;

                const calls = content.filter((b) => b.type === "tool_use");
                if (!calls.length) {
                    if (res.stopReason === "max_tokens") ui.notice("La respuesta se cortó por el límite de tokens.", "warn");
                    break;
                }

                const results = [];
                for (const call of calls) {
                    // Si la salida se cortó, la entrada de la herramienta puede estar incompleta
                    if (res.stopReason === "max_tokens") {
                        results.push(this._result(call, ui, "error", "La entrada se cortó por el límite de tokens; divide el trabajo en partes más pequeñas.", call.name));
                        continue;
                    }
                    if (signal.aborted) {
                        results.push(this._result(call, ui, "error", "Interrumpido por el usuario.", call.name));
                        continue;
                    }
                    results.push(await this._runTool(call, ctx, ui));
                }
                this.messages.push({ role: "user", content: results });
                if (signal.aborted) break;
            }
            ui.turnEnd && ui.turnEnd({ usage: this.usage });
        } catch (err) {
            if (signal.aborted || err.name === "AbortError" || /abort/i.test(err.constructor && err.constructor.name)) {
                ui.notice("Interrumpido.", "warn");
            } else {
                throw err;
            }
        } finally {
            this.busy = false;
            this.controller = null;
            this.save();
        }
    }

    _result(call, ui, status, text, summary, lines) {
        ui.toolResult(call.id, { status, summary, lines });
        return { type: "tool_result", tool_use_id: call.id, content: text, is_error: status !== "ok" };
    }

    async _runTool(call, ctx, ui) {
        const tool = tools.find((t) => t.name === call.name);
        ui.toolCall({ id: call.id, name: call.name, input: call.input });
        if (!tool) return this._result(call, ui, "error", `No existe la herramienta ${call.name}.`, call.name);
        if (tool.when && !tool.when(this)) return this._result(call, ui, "error", "Minecraft no está activo: pide al usuario que escriba /minecraft.", "Minecraft no está activo");

        // Con eager input streaming el servidor ya no valida: lo hacemos aquí
        const bad = validate(tool.input_schema, call.input);
        if (bad) return this._result(call, ui, "error", `INVALID_INPUT: ${bad}. Vuelve a intentarlo con una entrada válida.`, bad);

        try {
            const req = tool.permission(call.input, ctx);
            if (req && !(req.key && this.perms.granted(req.key))) {
                const answer = await ui.askPermission({ ...req, tool: call.name, input: call.input });
                if (answer.decision === "deny") {
                    const why = answer.reason ? ` Motivo: ${answer.reason}` : "";
                    return this._result(call, ui, "denied", `El usuario no dio permiso.${why}`, "sin permiso");
                }
                if (answer.decision === "always") this.perms.grant(req.key);
            }
            const out = await tool.run(call.input, ctx);
            const d = out.display || {};
            ui.toolResult(call.id, { status: out.isError ? "error" : "ok", summary: d.summary, lines: d.lines, hidden: d.hidden, model: d.model });
            return { type: "tool_result", tool_use_id: call.id, content: out.content, is_error: !!out.isError };
        } catch (err) {
            const msg = err instanceof ToolError ? err.message : `Error: ${err.message}`;
            return this._result(call, ui, "error", msg, msg);
        }
    }

    /** Resume la conversación para liberar contexto. */
    async compact(ui) {
        const ref = this.model;
        const client = providers.clientFor(ref.providerId);
        this.busy = true;
        this.controller = new AbortController();
        try {
            const res = await client.stream({
                model: ref.model,
                system: this.system,
                messages: [...this.messages, { role: "user", content: [{ type: "text", text: "Resume esta conversación para continuarla en una sesión nueva: objetivo, decisiones, archivos tocados, estado actual y próximos pasos. Solo el resumen." }] }]
                    .map((m) => ({ ...m, content: m.content.filter((b) => b.type !== "thinking" && b.type !== "redacted_thinking") })),
                tools: [],
                signal: this.controller.signal,
            }, { text: (d) => ui.text(d) });
            const summary = res.content.filter((b) => b.type === "text").map((b) => b.text).join("");
            this.messages = [{ role: "user", content: [{ type: "text", text: `Resumen de la conversación anterior:\n\n${summary}` }] },
                { role: "assistant", content: [{ type: "text", text: "Entendido, sigo desde ahí." }] }];
            this.usage.lastInput = res.usage.output;
            this.save();
            return summary;
        } finally {
            this.busy = false;
            this.controller = null;
        }
    }
}

module.exports = { Session };
