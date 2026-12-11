const fs = require("fs");
const fse = require("fs-extra");
const path = require("path");
const chokidar = require("chokidar");
const { exec } = require("child_process");
const { promisify } = require("util");
const ui = require("../../lib/src/ui");

const { MenuCompiler } = require("../../lib/src/compilers/MenuCompilers");
const { CopyGuyCompile } = require("../../lib/src/compilers/CopyGuy");
const { UICompileDir } = require("../../lib/src/compilers/UICompiler");
const { toolConnect } = require("../../lib");
const { getMinecraftPath } = require("../../lib/src/utils/minecraft");
const { readConfig, addonFoldersExist } = require("../../lib/src/utils/config");

const execAsync = promisify(exec);
const { theme, term: T } = ui;

exports.command = "watch";
exports.desc = "Vigilar cambios y sincronizar con Minecraft automáticamente";
exports.builder = {};

/**
 * Salida:
 *   █▓▒░ pcake watch  ·  MiAddon[dev] → Minecraft
 *   ✓ Listo  ·  TS ✓  BP ✓  RP ✓  UI ✓  ·  1.20s
 *   12:01:03  ▌BP  ✓ sincronizado  reload all
 *   ░▒▓█▓▒░ vigilando · BP 12:01:03 · RP — · TS ✓ · ws ○ /connect localhost:8080   ← barra viva
 */
exports.handler = async function (argv) {
    if (!addonFoldersExist()) {
        await ui.header("watch");
        ui.error(`Faltan las carpetas "addon/BP" y "addon/RP".`);
        console.log("");
        process.exitCode = 1;
        return;
    }

    const config = readConfig();
    const minecraftPath = getMinecraftPath();
    const packName = `${config.name}[${config.identifier}]`;
    const hasTs = fs.existsSync("./tsconfig.json");

    const BP_SRC = "./addon/BP";
    const RP_SRC = "./addon/RP";
    const TS_SRC = "./scripts";
    const BP_DEST = path.join(minecraftPath, "development_behavior_packs", `${packName} - BP`);
    const RP_DEST = path.join(minecraftPath, "development_resource_packs", `${packName} - RP`);

    await ui.header("watch", [[packName, theme.white], [" → ", theme.faint], ["Minecraft", theme.white]]);

    // ── Estado que muestra la barra viva ────────────────────────────────────
    const state = {
        bp: null, rp: null,              // hora del último sync
        ts: hasTs ? "ok" : null,         // ok · err · busy
        ws: 0,                           // clientes conectados
        syncs: 0,
        since: Date.now(),
    };
    const clock = () => new Date().toLocaleTimeString("es", { hour12: false });

    const statusLine = ({ frame, plasma }) => {
        const sep = T.fg(theme.faint, "  ·  ");
        const when = (t) => (t ? T.fg(theme.white, t) : T.fg(theme.faint, "—"));
        const parts = [
            `${plasma} ${T.fg(theme.pink, "vigilando")}`,
            `${T.fg(theme.muted, "BP")} ${when(state.bp)}  ${T.fg(theme.muted, "RP")} ${when(state.rp)}`,
        ];
        if (state.ts) {
            const ts = state.ts === "ok" ? T.fg(theme.ok, "✓")
                : state.ts === "err" ? T.fg(theme.err, "✗")
                : T.fg(frame % 6 < 3 ? theme.white : theme.pink, "◆");
            parts.push(`${T.fg(theme.muted, "TS")} ${ts}`);
        }
        parts.push(state.ws
            ? `${T.fg(theme.ok, "ws ●")} ${T.fg(theme.muted, "conectado")}`
            : `${T.fg(theme.faint, "ws ○")} ${T.fg(theme.muted, "/connect localhost:8080")}`);
        parts.push(T.fg(theme.muted, `${state.syncs} syncs`));
        return parts.join(sep);
    };

    const uptime = () => {
        const s = Math.floor((Date.now() - state.since) / 1000);
        return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, "0")}s`;
    };
    const live = new ui.Live(statusLine, {
        farewell: () => `${T.fg(theme.pink, "■")} ${T.fg(theme.white, "watch detenido")}${T.fg(theme.faint, "  ·  ")}${T.fg(theme.muted, `${state.syncs} syncs en ${uptime()}`)}`,
    });

    // ── WebSocket con Minecraft ─────────────────────────────────────────────
    toolConnect.startWSServer(8080);
    toolConnect.on("connection", () => {
        state.ws++;
        live.event("WS", "Minecraft conectado", "ok");
        toolConnect.subscribe("PlayerMessage");
        toolConnect.sendCommand('tellraw @a {"rawtext":[{"text":"§a█▓▒░ PCake Conectado..."}]}');
    });
    toolConnect.on("disconnect", () => {
        state.ws = Math.max(0, state.ws - 1);
        live.event("WS", "Minecraft desconectado", "warn");
    });

    // ── TypeScript ──────────────────────────────────────────────────────────

    /**
     * Compila TypeScript con `tsc` (asíncrono, para no congelar la interfaz).
     *
     * Flujo con el watcher de BP:
     *   - Si compila → tsc escribe nuevos .js en addon/BP/scripts/
     *     → el watcher de BP los detecta → sincroniza automáticamente.
     *   - Si falla → no se escriben nuevos archivos → no hay sync
     *     → Minecraft conserva el último código que funcionaba.
     */
    let tsRunning = false, tsAgain = false;
    const compileTs = async ({ quiet = false } = {}) => {
        if (!hasTs) return true;
        if (tsRunning) { tsAgain = true; return; }
        tsRunning = true;
        state.ts = "busy";
        live.pulse(0.7);
        const t0 = Date.now();
        let ok = true;
        try {
            await execAsync("tsc");
            state.ts = "ok";
            if (!quiet) live.event("TS", "compilado", "ok", ui.fx.elapsed(Date.now() - t0));
        } catch (err) {
            ok = false;
            state.ts = "err";
            const lines = (err.stdout ? err.stdout.toString() : err.message)
                .split("\n")
                .filter((l) => l.trim());
            const n = lines.filter((l) => /error TS\d+/.test(l)).length || lines.length;
            if (!quiet) {
                live.event("TS", `${n} error${n === 1 ? "" : "es"}`, "err");
                lines.slice(0, 4).forEach((l) => live.print(`             ${T.fg(theme.warn, l.trim())}`));
                if (lines.length > 4) live.print(`             ${T.fg(theme.muted, `…y ${lines.length - 4} líneas más`)}`);
            }
            toolConnect.sendCommand('tellraw @a {"rawtext":[{"text":"§4[TS ERROR] Revisa la terminal."}]}');
            lines.slice(0, 3).forEach((line) => {
                const clean = line.replace(/\\/g, "/").replace(/"/g, "'").trim();
                toolConnect.sendCommand(`tellraw @a {"rawtext":[{"text":"§6${clean}"}]}`);
            });
            if (quiet) throw Object.assign(new Error(`${n} error(es) de TypeScript`), { lines });
        } finally {
            tsRunning = false;
            if (tsAgain) { tsAgain = false; compileTs(); }
        }
        return ok;
    };

    // ── Sincronización ──────────────────────────────────────────────────────

    const nopcakeui = (src) => !src.endsWith(".pcakeui");

    /**
     * Sincroniza una carpeta y envía reload a Minecraft.
     * Agrupa los cambios que llegan juntos (p. ej. tsc escribiendo varios .js)
     * en un solo sync; si alguno necesita "reload all", gana ese.
     */
    const pending = {};
    const queueSync = (label, source, target, reloadCommand = "reload all", filter = undefined) => {
        const q = pending[label] || (pending[label] = { files: 0, reload: "reload" });
        q.files++;
        if (reloadCommand === "reload all") q.reload = "reload all";
        clearTimeout(q.timer);
        q.timer = setTimeout(async () => {
            delete pending[label];
            const t0 = Date.now();
            try {
                const opts = { overwrite: true };
                if (filter) opts.filter = filter;
                await fse.copy(source, target, opts);
                state[label.toLowerCase()] = clock();
                state.syncs++;
                const files = q.files > 1 ? `${q.files} cambios · ` : "";
                live.event(label, "sincronizado", "ok", `${files}${q.reload} · ${ui.fx.elapsed(Date.now() - t0)}`);
                toolConnect.sendCommand('tellraw @a {"rawtext":[{"text":"§8░ Reload ░"}]}');
                toolConnect.sendCommand(q.reload);
            } catch (err) {
                live.event(label, `error al sincronizar: ${err.message}`, "err");
            }
        }, 120);
    };

    // Devuelve el comando de reload según si el archivo está en BP/scripts/ o no.
    const getBPReloadCommand = (changedFile) => {
        const rel = path.relative(path.join(BP_SRC, "scripts"), changedFile);
        const isInScripts = !rel.startsWith("..") && !path.isAbsolute(rel);
        return isInScripts ? "reload" : "reload all";
    };

    // ── Git commits remotos ─────────────────────────────────────────────────

    let lastCommitSha = null;

    const checkGitCommits = async () => {
        if (!fs.existsSync(".git")) return;

        try {
            let branch = "main";
            try {
                const { stdout } = await execAsync("git symbolic-ref --short refs/remotes/origin/HEAD");
                branch = stdout.trim().split("/").pop();
            } catch { /* sin remoto configurado → usamos "main" */ }

            await execAsync(`git fetch origin ${branch}`);

            const { stdout: logOut } = await execAsync(`git log origin/${branch} -1 --format="%H|%an|%s"`);
            const trimmed = logOut.trim();
            if (!trimmed) return;

            const [sha, author, message] = trimmed.split("|");

            if (lastCommitSha && lastCommitSha !== sha) {
                live.event("GIT", `${author}: ${message}`, "info");
                toolConnect.sendCommand(
                    `tellraw @a {"rawtext":[{"text":"§d[Git] §e@${author}§d: §7${message}"}]}`
                );
            }

            lastCommitSha = sha;
        } catch { /* sin conexión o sin git, ignorar */ }
    };

    // ── Inicio: compilación y sync inicial en una sola línea ────────────────
    // Nota: el sync de startup copia los archivos SIN enviar "reload" a Minecraft,
    // porque en este momento el jugador puede estar en el mundo con scripts activos.
    // El "reload" solo se envía cuando el desarrollador guarda un archivo (watcher).

    const pipe = new ui.Pipeline([["ts", "TS"], ["bp", "BP"], ["rp", "RP"], ["ui", "UI"]]).start();
    if (!hasTs) pipe.skip("ts");
    else await pipe.step("ts", "compilando TypeScript", () => compileTs({ quiet: true }), { soft: true });

    const startupSync = (source, target, filter) => async () => {
        await fse.emptyDir(target);
        await fse.copy(source, target, filter ? { filter } : {});
    };
    await pipe.step("bp", "copiando Behavior Pack", startupSync(BP_SRC, BP_DEST), { soft: true });
    await pipe.step("rp", "copiando Resource Pack", startupSync(RP_SRC, RP_DEST, nopcakeui), { soft: true });
    await pipe.step("ui", "compilando .pcakeui", async () => UICompileDir(RP_SRC, RP_DEST), { soft: true });
    await pipe.done("Listo");

    for (const { step, err } of pipe.errors) {
        const lines = err.lines || [err.message];
        console.log(`     ${T.fg(theme.warn, `${step.label}: ${lines[0]}`)}`);
        lines.slice(1, 4).forEach((l) => console.log(`     ${T.fg(theme.warn, l)}`));
    }

    live.start();

    checkGitCommits();
    setInterval(checkGitCommits, 5 * 60 * 1000); // revisar git cada 5 minutos

    // ── Watchers ────────────────────────────────────────────────────────────
    // ignoreInitial: true → no dispara eventos para los archivos ya existentes al arrancar.

    // Watcher de BP
    chokidar
        .watch(BP_SRC, { persistent: true, ignoreInitial: true })
        .on("add",    (f) => queueSync("BP", BP_SRC, BP_DEST, getBPReloadCommand(f)))
        .on("change", (f) => {
            // Ejecutar compiladores especiales según la extensión
            const ext = path.extname(f);
            if (ext === ".pcakemenu")     MenuCompiler();
            if (ext === ".pcakecopyguy")  CopyGuyCompile(f);

            queueSync("BP", BP_SRC, BP_DEST, getBPReloadCommand(f));
        })
        .on("unlink", (f) => queueSync("BP", BP_SRC, BP_DEST, getBPReloadCommand(f)));

    // Recompila todos los .pcakeui del RP y regenera screen files + _ui_defs.json
    const recompileUI = () => {
        const n = UICompileDir(RP_SRC, RP_DEST);
        if (n > 0) live.event("UI", `${n} archivo(s) .pcakeui compilado(s)`, "ok");
    };

    // Watcher de RP
    const onRP = (f) => {
        if (f.endsWith(".pcakeui")) recompileUI();
        else queueSync("RP", RP_SRC, RP_DEST, "reload all", nopcakeui);
    };
    chokidar
        .watch(RP_SRC, { persistent: true, ignoreInitial: true })
        .on("add", onRP)
        .on("change", onRP)
        .on("unlink", onRP);

    // Watcher de TypeScript
    // Solo compila — el watcher de BP se encarga del sync cuando detecta los .js generados.
    if (hasTs) {
        chokidar
            .watch(TS_SRC, { persistent: true, ignoreInitial: true })
            .on("change", (changedFile) => {
                if (changedFile.endsWith(".ts")) compileTs();
            });
    }
};
