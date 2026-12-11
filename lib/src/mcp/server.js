/**
 * server.js — servidor MCP (Model Context Protocol) por stdio.
 *
 * JSON-RPC 2.0, un mensaje por línea. Expone el puente con Minecraft como
 * herramientas para cualquier cliente MCP (Claude Code, Claude Desktop,
 * Cursor, opencode...).
 *
 *   minecraft_status     ¿conectado? puerto, suscripciones (puede esperar la conexión)
 *   minecraft_command    uno o varios comandos, con su respuesta
 *   minecraft_events     chat y eventos recientes (puede esperar eventos nuevos)
 *   minecraft_subscribe  suscribirse / desuscribirse de un evento
 */

const readline = require("readline");

const PROTOCOLS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
const VERSION = (() => { try { return require("../../../package.json").version; } catch { return "0.0.0"; } })();

const EVENTS_HELP = "Eventos útiles: PlayerMessage (chat), BlockPlaced, BlockBroken, ItemUsed, ItemAcquired, ItemCrafted, MobKilled, PlayerDied, PlayerTravelled, PlayerTransform (muy frecuente).";

const INSTRUCTIONS = [
    "Puente con Minecraft Bedrock por WebSocket (pcake mcp).",
    "Antes de mandar comandos comprueba la conexión con minecraft_status; si no hay conexión, pide al usuario que escriba en el juego /connect localhost:<puerto> (el puerto lo da minecraft_status) con los trucos activados.",
    "Los comandos se escriben sin la barra inicial y se ejecutan como el jugador conectado (por ejemplo: 'reload', 'give @s diamond 3', 'summon hh:popuco ~ ~ ~').",
    "Tras sincronizar un addon usa 'reload' para recargar scripts y funciones. Para ver el chat o lo que pasa en el mundo usa minecraft_events.",
].join(" ");

const TOOLS = [
    {
        name: "minecraft_status",
        description: "Estado del puente con Minecraft Bedrock: si el juego está conectado, el puerto para /connect, los eventos suscritos y cuántos eventos hay guardados. Con wait espera hasta esos segundos a que el juego se conecte.",
        inputSchema: {
            type: "object",
            properties: { wait: { type: "number", description: "Segundos a esperar la conexión (0–120). Por defecto 0." } },
        },
        annotations: { readOnlyHint: true },
    },
    {
        name: "minecraft_command",
        description: "Ejecuta comandos de Minecraft Bedrock en el mundo conectado, como el jugador, y devuelve la respuesta de cada uno (statusCode 0 = bien, negativo = error, más los datos extra que dé el juego). Sin '/' inicial. Para varios comandos usa commands: se ejecutan en orden.",
        inputSchema: {
            type: "object",
            properties: {
                command: { type: "string", description: "Un comando, por ejemplo 'give @s diamond 3'." },
                commands: { type: "array", items: { type: "string" }, description: "Varios comandos en orden." },
                stop_on_error: { type: "boolean", description: "Con commands: parar en el primer error. Por defecto false." },
                timeout: { type: "number", description: "Segundos máximos por comando. Por defecto 10." },
            },
        },
    },
    {
        name: "minecraft_events",
        description: "Lee el chat y los eventos recientes del juego (por defecto solo PlayerMessage está suscrito). Usa since con el último seq que viste para leer solo lo nuevo, y wait para esperar eventos nuevos (por ejemplo, que el jugador escriba algo en el chat). " + EVENTS_HELP,
        inputSchema: {
            type: "object",
            properties: {
                since: { type: "number", description: "Devuelve eventos con seq mayor que este. Por defecto 0." },
                names: { type: "array", items: { type: "string" }, description: "Filtrar por nombre de evento." },
                limit: { type: "number", description: "Máximo de eventos (1–200). Por defecto 50." },
                wait: { type: "number", description: "Si no hay eventos, esperar hasta estos segundos (0–60)." },
            },
        },
        annotations: { readOnlyHint: true },
    },
    {
        name: "minecraft_subscribe",
        description: "Suscribe (o desuscribe con unsubscribe: true) el puente a un evento del juego para que aparezca en minecraft_events. " + EVENTS_HELP,
        inputSchema: {
            type: "object",
            properties: {
                event: { type: "string", description: "Nombre del evento, por ejemplo BlockPlaced." },
                unsubscribe: { type: "boolean" },
            },
            required: ["event"],
        },
    },
];

const clamp = (v, lo, hi, d) => (typeof v === "number" && isFinite(v) ? Math.min(hi, Math.max(lo, v)) : d);
const text = (t, isError = false) => ({ content: [{ type: "text", text: t }], isError });

/** Quita del cuerpo de la respuesta lo que ya se muestra aparte. */
function extra(body) {
    const rest = { ...body };
    delete rest.statusCode;
    delete rest.statusMessage;
    return Object.keys(rest).length ? " " + JSON.stringify(rest) : "";
}

function describeEvent(e) {
    const t = new Date(e.time).toLocaleTimeString("es", { hour12: false });
    const b = e.body || {};
    if (e.name === "PlayerMessage") {
        const who = b.sender || "?";
        const kind = b.type && b.type !== "chat" ? ` (${b.type})` : "";
        return `#${e.seq} ${t} chat${kind} <${who}> ${b.message || ""}`;
    }
    const props = b.properties || b;
    return `#${e.seq} ${t} ${e.name} ${JSON.stringify(props).slice(0, 400)}`;
}

function createHandlers(bridge) {
    return {
        async minecraft_status({ wait }) {
            const ms = clamp(wait, 0, 120, 0) * 1000;
            const ok = await bridge.waitConnection(ms);
            const lines = [
                ok ? `Conectado (${bridge.clients.length} cliente${bridge.clients.length === 1 ? "" : "s"}).` : "No conectado.",
                `Puerto: ${bridge.port}  →  en el juego: /connect localhost:${bridge.port}`,
                `Suscripciones: ${[...bridge.subs].join(", ") || "ninguna"}`,
                `Eventos guardados: ${bridge.log.length} (último seq: ${bridge.seq})`,
            ];
            if (!ok) lines.push("Requisitos: trucos activados y, en Ajustes > General, 'Requerir WebSockets cifrados' desactivado.");
            return text(lines.join("\n"));
        },

        async minecraft_command({ command, commands, stop_on_error, timeout }) {
            const list = Array.isArray(commands) && commands.length ? commands : command ? [command] : [];
            if (!list.length) return text("Falta command o commands.", true);
            if (list.some((c) => typeof c !== "string")) return text("Cada comando debe ser un texto.", true);
            if (!bridge.connected) return text(bridge.hint(), true);
            const ms = clamp(timeout, 1, 120, 10) * 1000;
            const out = [];
            let failed = 0;
            for (const c of list) {
                let r;
                try { r = await bridge.command(c, { timeout: ms }); } catch (err) { r = { ok: false, statusCode: -1, statusMessage: err.message, body: {} }; }
                if (!r.ok) failed++;
                out.push(`${r.ok ? "✓" : "✗"} /${String(c).trim().replace(/^\/+/, "")}  →  [${r.statusCode}] ${r.statusMessage}${extra(r.body)}`);
                if (!r.ok && stop_on_error) {
                    if (out.length < list.length) out.push(`(se detuvo: quedaron ${list.length - out.length} sin ejecutar)`);
                    break;
                }
            }
            return text(out.join("\n"), failed === list.length);
        },

        async minecraft_events({ since, names, limit, wait }) {
            const opts = { since: clamp(since, 0, Infinity, 0), names: Array.isArray(names) ? names : null, limit: clamp(limit, 1, 200, 50) };
            const evs = await bridge.waitEvents(opts, clamp(wait, 0, 60, 0) * 1000);
            const head = bridge.connected ? "" : "(Minecraft no está conectado)\n";
            if (!evs.length) return text(`${head}Sin eventos nuevos. Último seq: ${bridge.seq}.`);
            return text(head + evs.map(describeEvent).join("\n") + `\n— último seq: ${evs[evs.length - 1].seq}`);
        },

        async minecraft_subscribe({ event, unsubscribe }) {
            if (typeof event !== "string" || !/^\w+$/.test(event)) return text("event debe ser un nombre como BlockPlaced.", true);
            if (unsubscribe) bridge.unsubscribe(event); else bridge.subscribe(event);
            return text(`${unsubscribe ? "Desuscrito de" : "Suscrito a"} ${event}. Suscripciones: ${[...bridge.subs].join(", ") || "ninguna"}.${bridge.connected ? "" : " Se aplicará cuando Minecraft se conecte."}`);
        },
    };
}

/**
 * Atiende el protocolo MCP por stdin/stdout.
 * @returns {Promise<void>} se resuelve cuando el cliente cierra stdin
 */
function serve(bridge, { input = process.stdin, output = process.stdout, log = () => {} } = {}) {
    const handlers = createHandlers(bridge);
    const send = (msg) => output.write(JSON.stringify(msg) + "\n");
    const reply = (id, result) => send({ jsonrpc: "2.0", id, result });
    const fail = (id, code, message) => send({ jsonrpc: "2.0", id, error: { code, message } });

    async function handle(msg) {
        const { id, method, params = {} } = msg;
        const isRequest = id !== undefined && id !== null;
        if (!method) return; // respuestas del cliente: no hacemos peticiones
        switch (method) {
            case "initialize": {
                const asked = params.protocolVersion;
                log(`cliente: ${(params.clientInfo && params.clientInfo.name) || "?"}`);
                return reply(id, {
                    protocolVersion: PROTOCOLS.includes(asked) ? asked : PROTOCOLS[0],
                    capabilities: { tools: { listChanged: false } },
                    serverInfo: { name: "pcake-minecraft", title: "PammCake · Minecraft Bedrock", version: VERSION },
                    instructions: INSTRUCTIONS,
                });
            }
            case "ping":
                return isRequest && reply(id, {});
            case "tools/list":
                return reply(id, { tools: TOOLS });
            case "tools/call": {
                const fn = handlers[params.name];
                if (!fn) return fail(id, -32602, `Herramienta desconocida: ${params.name}`);
                try {
                    return reply(id, await fn(params.arguments || {}));
                } catch (err) {
                    return reply(id, text(`Error: ${err.message}`, true));
                }
            }
            case "resources/list": return reply(id, { resources: [] });
            case "prompts/list": return reply(id, { prompts: [] });
            default:
                if (isRequest) fail(id, -32601, `Método no soportado: ${method}`);
        }
    }

    return new Promise((resolve) => {
        const rl = readline.createInterface({ input, crlfDelay: Infinity });
        rl.on("line", (line) => {
            if (!line.trim()) return;
            let msg;
            try { msg = JSON.parse(line); } catch { return fail(null, -32700, "JSON inválido"); }
            for (const m of Array.isArray(msg) ? msg : [msg]) handle(m).catch((err) => log(`error: ${err.message}`));
        });
        rl.on("close", resolve);
    });
}

module.exports = { serve, TOOLS, createHandlers, describeEvent };
