// `pcake mcp`: servidor MCP conectado a Minecraft Bedrock por WebSocket.
//
// - Lanzado por un cliente MCP (stdin no es una terminal): habla MCP por stdio
//   y expone el juego como herramientas (minecraft_command, minecraft_events...).
// - Abierto a mano en una terminal: consola en vivo con el chat y los eventos
//   del juego, donde también puedes escribir comandos.

exports.command = "mcp";
exports.desc = "Servidor MCP conectado a Minecraft Bedrock por WebSocket (/connect)";
exports.builder = (y) => y
    .option("port", { type: "number", default: 8080, description: "Puerto WebSocket para /connect en el juego" })
    .option("subscribe", { type: "string", default: "PlayerMessage", description: "Eventos a suscribir, separados por comas" });

exports.handler = async function (argv) {
    const { MinecraftBridge } = require("../../lib/src/mcp/bridge");
    const subscribe = String(argv.subscribe || "").split(",").map((s) => s.trim()).filter(Boolean);
    const bridge = new MinecraftBridge({ subscribe });

    if (!process.stdin.isTTY) return runServer(bridge, argv);
    return runConsole(bridge, argv);
};

// ── Modo MCP (stdio) ────────────────────────────────────────────────────────
async function runServer(bridge, argv) {
    const { serve } = require("../../lib/src/mcp/server");
    // stdout es solo para el protocolo: cualquier log va a stderr
    const err = (s) => process.stderr.write(`[pcake mcp] ${s}\n`);
    console.log = console.info = console.warn = console.error = (...a) => err(a.join(" "));

    try {
        await bridge.listen(argv.port);
    } catch (e) {
        err(e.message);
        process.exitCode = 1;
        return;
    }
    err(`esperando a Minecraft en ws://localhost:${bridge.port}  (en el juego: /connect localhost:${bridge.port})`);
    bridge.on("connect", () => {
        err("Minecraft conectado");
        bridge.command('tellraw @a {"rawtext":[{"text":"§d█▓▒░ §fPCake MCP §7conectado"}]}').catch(() => {});
    });
    bridge.on("disconnect", () => err("Minecraft desconectado"));
    bridge.on("error", (e) => err(`error: ${e.message}`));

    await serve(bridge, { log: err });
    bridge.close();
    process.exit(0);
}

// ── Modo consola (terminal) ─────────────────────────────────────────────────
async function runConsole(bridge, argv) {
    const ui = require("../../lib/src/ui");
    const { theme, term: T } = ui;
    const { describeEvent } = require("../../lib/src/mcp/server");

    await ui.header("mcp", [["Minecraft Bedrock", theme.white], [" ⇄ ", theme.faint], ["MCP", theme.white]]);
    try {
        await bridge.listen(argv.port);
    } catch (e) {
        ui.error(e.message);
        process.exitCode = 1;
        return;
    }

    const win = process.platform === "win32";
    ui.card([
        ["En el juego", `/connect localhost:${bridge.port}`],
        ["Claude Code", win ? "claude mcp add minecraft -- cmd /c pcake mcp" : "claude mcp add minecraft -- pcake mcp"],
        ["Otros clientes", '{ "command": "pcake", "args": ["mcp"] }'],
    ], "Conectar");
    if (bridge.port !== argv.port) ui.warn(`El puerto ${argv.port} estaba ocupado: usando ${bridge.port}.`);
    console.log(T.fg(theme.faint, `  Trucos activados · Ajustes › General › "Requerir WebSockets cifrados" desactivado`));
    console.log(T.fg(theme.faint, `  Escribe un comando y pulsa Enter para mandarlo al juego · Ctrl+C para salir`));
    console.log("");

    const state = { input: "", history: [], hist: -1, commands: 0, since: Date.now() };
    const uptime = () => {
        const s = Math.floor((Date.now() - state.since) / 1000);
        return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
    };

    const status = ({ frame, plasma }) => {
        const sep = T.fg(theme.faint, "  ·  ");
        const ws = bridge.connected
            ? `${T.fg(theme.ok, "ws ●")} ${T.fg(theme.muted, "conectado")}`
            : `${T.fg(theme.faint, "ws ○")} ${T.fg(theme.muted, `/connect localhost:${bridge.port}`)}`;
        const caret = frame % 16 < 9 ? T.fg(theme.pink, "▌") : " ";
        const input = state.input
            ? T.fg(theme.white, state.input.length > 48 ? "…" + state.input.slice(-47) : state.input)
            : "";
        return [`${plasma} ${T.fg(theme.pink, "mcp")}`, ws, T.fg(theme.muted, `${bridge.seq} eventos`)].join(sep)
            + sep + `${T.fg(theme.pink, "›")} ${input}${caret}`;
    };

    const live = new ui.Live(status, {
        farewell: () => `${T.fg(theme.pink, "■")} ${T.fg(theme.white, "mcp detenido")}${T.fg(theme.faint, "  ·  ")}${T.fg(theme.muted, `${state.commands} comandos en ${uptime()}`)}`,
    }).start();

    const shorten = (s, n = 90) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
    bridge.on("connect", () => {
        live.event("WS", "Minecraft conectado", "ok");
        bridge.command('tellraw @a {"rawtext":[{"text":"§d█▓▒░ §fPCake MCP §7conectado"}]}').catch(() => {});
    });
    bridge.on("disconnect", () => live.event("WS", "Minecraft desconectado", "warn"));
    bridge.on("error", (e) => live.event("WS", e.message, "err"));
    bridge.on("event", (e) => {
        if (e.name === "PlayerMessage") {
            const b = e.body || {};
            if (b.type === "tell" || b.type === "say" || b.sender === "External") return; // ecos de nuestros propios comandos
            live.event("CHAT", shorten(`<${b.sender || "?"}> ${b.message || ""}`), "info");
        } else live.event("EV", shorten(describeEvent(e).replace(/^#\d+ \S+ /, "")), "info");
    });

    const send = async (line) => {
        const cmd = line.trim().replace(/^\/+/, "");
        if (!cmd) return;
        state.history.unshift(cmd);
        state.commands++;
        if (!bridge.connected) return live.event("MC", bridge.hint(), "warn");
        const t0 = Date.now();
        const r = await bridge.command(cmd).catch((e) => ({ ok: false, statusMessage: e.message }));
        live.event("MC", shorten(`/${cmd}  →  ${r.statusMessage || (r.ok ? "ok" : "error")}`), r.ok ? "ok" : "err", ui.fx.elapsed(Date.now() - t0));
    };

    const quit = () => {
        live.stop();
        bridge.close();
        process.exit(0);
    };

    // Sin animaciones (--no-anim, NO_COLOR...) la barra no se dibuja: usamos readline.
    if (!live.active) {
        const rl = require("readline").createInterface({ input: process.stdin, output: process.stdout, prompt: "› " });
        rl.on("line", async (l) => { await send(l); rl.prompt(); });
        rl.on("close", quit);
        rl.prompt();
        return new Promise(() => {});
    }

    process.stdin.setRawMode(true);
    process.stdin.setEncoding("utf8");
    process.stdin.on("data", (data) => {
        if (data === "\x03" || data === "\x04") return quit();
        if (data === "\x1b[A" || data === "\x1b[B") {
            state.hist = Math.max(-1, Math.min(state.history.length - 1, state.hist + (data === "\x1b[A" ? 1 : -1)));
            state.input = state.hist >= 0 ? state.history[state.hist] : "";
            return;
        }
        if (data.startsWith("\x1b")) return;
        for (const ch of data) {
            if (ch === "\r" || ch === "\n") {
                const line = state.input;
                state.input = "";
                state.hist = -1;
                send(line);
            } else if (ch === "\x7f" || ch === "\b") {
                state.input = [...state.input].slice(0, -1).join("");
            } else if (ch === "\x15") {
                state.input = "";
            } else if (ch >= " ") {
                state.input += ch;
            }
        }
    });
    process.on("SIGINT", quit);
    return new Promise(() => {});
}
