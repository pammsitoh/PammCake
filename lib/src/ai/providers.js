/**
 * providers.js — proveedores de modelos para `pcake ai`.
 *
 * Formato interno de mensajes (el mismo de la API de Anthropic):
 *   { role: "user" | "assistant", content: [bloques] }
 *   bloques: text · tool_use {id,name,input} · tool_result {tool_use_id,content,is_error} · thinking
 *
 * Dos adaptadores:
 *   - anthropic: SDK oficial @anthropic-ai/sdk
 *   - openai:    API "chat completions" compatible (OpenAI, OpenRouter, Gemini, Groq, Ollama…)
 *
 * Cada cliente expone:
 *   listModels()                → [{ id, name, maxOutput? }]
 *   stream(req, on)             → { content, stopReason, usage }
 *     req: { model, system, messages, tools, effort, signal }
 *     on:  { text(delta), thinking(), toolStart({id,name}) }
 *   stopReason: end_turn · tool_use · max_tokens · refusal · pause_turn
 */

const store = require("./store");

// ─── Catálogo ────────────────────────────────────────────────────────────────

const CATALOG = [
    { id: "anthropic",  name: "Anthropic",     kind: "anthropic", env: ["ANTHROPIC_API_KEY"], keyHint: "platform.claude.com → API keys  (o `ant auth login`)", defaultModel: "claude-opus-5-5", envAuth: true },
    { id: "openai",     name: "OpenAI",        kind: "openai", baseURL: "https://api.openai.com/v1", env: ["OPENAI_API_KEY"], keyHint: "platform.openai.com/api-keys" },
    { id: "openrouter", name: "OpenRouter",    kind: "openai", baseURL: "https://openrouter.ai/api/v1", env: ["OPENROUTER_API_KEY"], keyHint: "openrouter.ai/keys" },
    { id: "google",     name: "Google Gemini", kind: "openai", baseURL: "https://generativelanguage.googleapis.com/v1beta/openai", env: ["GEMINI_API_KEY", "GOOGLE_API_KEY"], keyHint: "aistudio.google.com/apikey" },
    { id: "groq",       name: "Groq",          kind: "openai", baseURL: "https://api.groq.com/openai/v1", env: ["GROQ_API_KEY"], keyHint: "console.groq.com/keys" },
    { id: "deepseek",   name: "DeepSeek",      kind: "openai", baseURL: "https://api.deepseek.com/v1", env: ["DEEPSEEK_API_KEY"], keyHint: "platform.deepseek.com/api_keys" },
    { id: "xai",        name: "xAI",           kind: "openai", baseURL: "https://api.x.ai/v1", env: ["XAI_API_KEY"], keyHint: "console.x.ai" },
    { id: "mistral",    name: "Mistral",       kind: "openai", baseURL: "https://api.mistral.ai/v1", env: ["MISTRAL_API_KEY"], keyHint: "console.mistral.ai/api-keys" },
    { id: "ollama",     name: "Ollama (local)",    kind: "openai", baseURL: "http://localhost:11434/v1", noKey: true },
    { id: "lmstudio",   name: "LM Studio (local)", kind: "openai", baseURL: "http://localhost:1234/v1", noKey: true },
];

/** Catálogo + proveedores propios de config.json. */
function allProviders() {
    const custom = Object.entries(store.config.get().providers || {}).map(([id, p]) => ({
        id, name: p.name || id, kind: "openai", baseURL: p.baseURL, noKey: !!p.noKey, custom: true,
    }));
    return [...CATALOG, ...custom];
}

const getProvider = (id) => allProviders().find((p) => p.id === id) || null;

/** Clave de un proveedor: guardada con /connect, o de una variable de entorno. */
function resolveKey(provider) {
    const saved = store.auth.get(provider.id);
    if (saved && saved.key) return { key: saved.key, source: "guardada" };
    for (const name of provider.env || []) {
        if (process.env[name]) return { key: process.env[name], source: name };
    }
    if (saved && saved.env) return { key: null, source: "entorno" };
    return null;
}

/** ¿Está listo para usarse? */
function isConnected(provider) {
    if (provider.noKey) return true;
    return !!resolveKey(provider);
}

// ─── Errores legibles ────────────────────────────────────────────────────────

class ProviderError extends Error {
    constructor(message, { status, retryable } = {}) {
        super(message);
        this.status = status;
        this.retryable = !!retryable;
    }
}

// ─── Anthropic (SDK oficial) ─────────────────────────────────────────────────

function anthropicClient(provider) {
    const Anthropic = require("@anthropic-ai/sdk").default;
    const k = resolveKey(provider);
    // Sin clave guardada, el SDK resuelve solo: ANTHROPIC_API_KEY,
    // ANTHROPIC_AUTH_TOKEN o el perfil de `ant auth login`.
    const client = k && k.key ? new Anthropic({ apiKey: k.key }) : new Anthropic();
    const maxOut = new Map();

    const wrap = (err) => {
        if (err instanceof Anthropic.APIUserAbortError) return err;
        if (err instanceof Anthropic.AuthenticationError) return new ProviderError("Anthropic rechazó la clave. Usa /connect para cambiarla.", { status: 401 });
        if (err instanceof Anthropic.PermissionDeniedError) return new ProviderError(`Anthropic: sin permiso para este modelo (${err.message})`, { status: 403 });
        if (err instanceof Anthropic.NotFoundError) return new ProviderError(`Anthropic: no existe ese modelo (${err.message})`, { status: 404 });
        if (err instanceof Anthropic.RateLimitError) return new ProviderError("Anthropic: límite de uso alcanzado, espera un momento.", { status: 429 });
        if (err instanceof Anthropic.BadRequestError) return new ProviderError(`Anthropic: petición inválida (${err.message})`, { status: 400 });
        if (err instanceof Anthropic.APIConnectionError) return new ProviderError("No hay conexión con Anthropic.", { retryable: true });
        if (err instanceof Anthropic.APIError) return new ProviderError(`Anthropic ${err.status || ""}: ${err.message}`, { status: err.status });
        return err;
    };

    return {
        async listModels() {
            try {
                const out = [];
                for await (const m of client.models.list()) {
                    if (m.max_tokens) maxOut.set(m.id, m.max_tokens);
                    out.push({ id: m.id, name: m.display_name || m.id, maxOutput: m.max_tokens });
                }
                return out;
            } catch (err) {
                throw wrap(err);
            }
        },

        async stream({ model, system, messages, tools, effort, signal }, on = {}) {
            const params = {
                model,
                max_tokens: Math.min(64000, maxOut.get(model) || 64000),
                system: [{ type: "text", text: system }],
                cache_control: { type: "ephemeral" }, // caché automática del prefijo
                messages,
                tools: tools.map((t) => ({
                    name: t.name,
                    description: t.description,
                    input_schema: t.input_schema,
                    eager_input_streaming: true, // las entradas grandes llegan mientras se generan
                })),
            };
            if (effort) params.output_config = { effort };

            // Si la entrada de una herramienta llega como JSON ilegible o se corta
            // la conexión, se reintenta el turno (máx. 2). Los errores de la API no.
            for (let attempt = 0; ; attempt++) {
                try {
                    const stream = client.messages.stream(params, { signal });
                    stream.on("text", (d) => on.text && on.text(d));
                    stream.on("streamEvent", (ev) => {
                        if (ev.type !== "content_block_start") return;
                        const b = ev.content_block;
                        if (b.type === "tool_use" && on.toolStart) on.toolStart({ id: b.id, name: b.name });
                        if (b.type === "thinking" && on.thinking) on.thinking();
                    });
                    const msg = await stream.finalMessage();
                    const u = msg.usage || {};
                    return {
                        content: msg.content,
                        stopReason: msg.stop_reason,
                        usage: {
                            input: (u.input_tokens || 0) + (u.cache_read_input_tokens || 0) + (u.cache_creation_input_tokens || 0),
                            output: u.output_tokens || 0,
                            cacheRead: u.cache_read_input_tokens || 0,
                        },
                    };
                } catch (err) {
                    const isApi = err instanceof Anthropic.APIError || err instanceof Anthropic.APIUserAbortError;
                    if (isApi || (signal && signal.aborted) || attempt >= 2) throw wrap(err);
                }
            }
        },
    };
}

// ─── Compatible con OpenAI (fetch + SSE) ─────────────────────────────────────

/** Formato interno → mensajes de chat completions. */
function toOpenAI(system, messages) {
    const out = [{ role: "system", content: system }];
    for (const m of messages) {
        const blocks = typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content;
        if (m.role === "assistant") {
            const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("");
            const calls = blocks.filter((b) => b.type === "tool_use").map((b) => ({
                id: b.id, type: "function", function: { name: b.name, arguments: JSON.stringify(b.input || {}) },
            }));
            const msg = { role: "assistant", content: text || null };
            if (calls.length) msg.tool_calls = calls;
            out.push(msg);
        } else {
            for (const b of blocks.filter((x) => x.type === "tool_result")) {
                const content = typeof b.content === "string" ? b.content
                    : (b.content || []).map((c) => (c.type === "image" ? "[imagen omitida: este proveedor no recibe imágenes]" : c.text || "")).join("\n");
                out.push({ role: "tool", tool_call_id: b.tool_use_id, content: (b.is_error ? "ERROR: " : "") + content });
            }
            const text = blocks.filter((b) => b.type === "text").map((b) => b.text).join("\n");
            if (text) out.push({ role: "user", content: text });
        }
    }
    return out;
}

async function* sse(body) {
    const decoder = new TextDecoder();
    let buf = "";
    for await (const chunk of body) {
        buf += decoder.decode(chunk, { stream: true });
        let i;
        while ((i = buf.indexOf("\n")) >= 0) {
            const line = buf.slice(0, i).trim();
            buf = buf.slice(i + 1);
            if (!line.startsWith("data:")) continue;
            const data = line.slice(5).trim();
            if (data === "[DONE]") return;
            try { yield JSON.parse(data); } catch { /* línea parcial o comentario */ }
        }
    }
}

function openaiClient(provider) {
    const k = resolveKey(provider);
    const headers = { "content-type": "application/json" };
    if (k && k.key) headers.authorization = `Bearer ${k.key}`;
    if (provider.id === "openrouter") {
        headers["x-title"] = "pcake ai";
    }
    const base = provider.baseURL.replace(/\/$/, "");

    const request = async (pathname, init) => {
        let res;
        try {
            res = await fetch(base + pathname, { ...init, headers });
        } catch (err) {
            if (err.name === "AbortError") throw err;
            throw new ProviderError(`No hay conexión con ${provider.name} (${base}).`, { retryable: true });
        }
        if (!res.ok) {
            let detail = "";
            try { detail = (await res.text()).slice(0, 300); } catch { /* sin cuerpo */ }
            if (res.status === 401 || res.status === 403) {
                throw new ProviderError(`${provider.name} rechazó la clave. Usa /connect para cambiarla.`, { status: res.status });
            }
            throw new ProviderError(`${provider.name} ${res.status}: ${detail}`, { status: res.status });
        }
        return res;
    };

    return {
        async listModels() {
            const res = await request("/models", { method: "GET" });
            const json = await res.json();
            const data = Array.isArray(json) ? json : json.data || json.models || [];
            return data
                .map((m) => ({ id: String(m.id || m.name || "").replace(/^models\//, ""), name: m.name || m.id }))
                .filter((m) => m.id)
                .sort((a, b) => a.id.localeCompare(b.id));
        },

        async stream({ model, system, messages, tools, signal }, on = {}) {
            const body = {
                model,
                stream: true,
                stream_options: { include_usage: true },
                messages: toOpenAI(system, messages),
            };
            if (tools.length) {
                body.tools = tools.map((t) => ({
                    type: "function",
                    function: { name: t.name, description: t.description, parameters: t.input_schema },
                }));
            }

            let res;
            try {
                res = await request("/chat/completions", { method: "POST", body: JSON.stringify(body), signal });
            } catch (err) {
                // Algunos servidores no aceptan stream_options: reintento sin él
                if (err.status !== 400) throw err;
                delete body.stream_options;
                res = await request("/chat/completions", { method: "POST", body: JSON.stringify(body), signal });
            }

            let text = "";
            const calls = []; // por índice: { id, name, args }
            let finish = null;
            const usage = { input: 0, output: 0, cacheRead: 0 };

            for await (const chunk of sse(res.body)) {
                if (chunk.usage) {
                    usage.input = chunk.usage.prompt_tokens || 0;
                    usage.output = chunk.usage.completion_tokens || 0;
                }
                const choice = chunk.choices && chunk.choices[0];
                if (!choice) continue;
                const d = choice.delta || {};
                if (d.reasoning || d.reasoning_content) on.thinking && on.thinking();
                if (d.content) {
                    text += d.content;
                    on.text && on.text(d.content);
                }
                for (const tc of d.tool_calls || []) {
                    const idx = tc.index ?? calls.length;
                    if (!calls[idx]) {
                        calls[idx] = { id: tc.id || `call_${idx}_${Date.now()}`, name: "", args: "" };
                    }
                    const c = calls[idx];
                    if (tc.id) c.id = tc.id;
                    if (tc.function && tc.function.name) {
                        const first = !c.name;
                        c.name += tc.function.name;
                        if (first && on.toolStart) on.toolStart({ id: c.id, name: c.name });
                    }
                    if (tc.function && tc.function.arguments) c.args += tc.function.arguments;
                }
                if (choice.finish_reason) finish = choice.finish_reason;
            }

            const content = [];
            if (text) content.push({ type: "text", text });
            for (const c of calls.filter(Boolean)) {
                let input;
                try { input = c.args ? JSON.parse(c.args) : {}; } catch { input = { __invalid_json: c.args }; }
                // ids seguros para cualquier proveedor
                content.push({ type: "tool_use", id: c.id.replace(/[^a-zA-Z0-9_-]/g, "_"), name: c.name, input });
            }
            const stopReason = calls.length ? "tool_use"
                : finish === "length" ? "max_tokens"
                : finish === "content_filter" ? "refusal"
                : "end_turn";
            return { content, stopReason, usage };
        },
    };
}

// ─── Fábrica ─────────────────────────────────────────────────────────────────

const clients = new Map();

function clientFor(providerId) {
    const provider = getProvider(providerId);
    if (!provider) throw new ProviderError(`Proveedor desconocido: ${providerId}`);
    const key = `${providerId}:${JSON.stringify(resolveKey(provider))}`;
    if (!clients.has(key)) {
        clients.set(key, provider.kind === "anthropic" ? anthropicClient(provider) : openaiClient(provider));
    }
    return clients.get(key);
}

/** "anthropic/claude-opus-5-5" → { providerId, model } (el modelo puede llevar "/") */
function parseModelRef(ref) {
    if (!ref) return null;
    const i = ref.indexOf("/");
    if (i < 0) return null;
    return { providerId: ref.slice(0, i), model: ref.slice(i + 1) };
}

module.exports = {
    CATALOG, allProviders, getProvider, resolveKey, isConnected,
    clientFor, parseModelRef, ProviderError, toOpenAI,
};
