// `pcake ai`: agente con tus propias API keys (estilo opencode).
// Las dependencias pesadas se cargan dentro del handler para no
// frenar el arranque de los demás comandos.

exports.command = "ai [prompt..]";
exports.desc = "Agente de IA para tu addon (conecta tus modelos con /models)";
exports.builder = (y) => y
    .option("print", { alias: "p", type: "boolean", description: "Sin interfaz: responde al prompt y termina" })
    .option("model", { alias: "m", type: "string", description: "Modelo proveedor/modelo (ej. anthropic/claude-opus-5-5)" })
    .option("continue", { alias: "c", type: "boolean", description: "Continuar la última sesión de esta carpeta" })
    .option("skill", { type: "string", description: "Usar solo estas skills en esta sesión (nombres separados por comas)" })
    .option("add-skill", { type: "string", description: "Registrar una carpeta de skills y salir" })
    .option("yes", { type: "boolean", description: "Con --print: permitir herramientas que piden permiso" });

exports.handler = async function (argv) {
    const store = require("../../lib/src/ai/store");
    const skillsMod = require("../../lib/src/ai/skills");
    const { Session } = require("../../lib/src/ai/agent");
    const ui = require("../../lib/src/ui");
    const { theme, term: T } = ui;

    // ── pcake ai --add-skill <ruta> ─────────────────────────────────────────
    if (argv.addSkill) {
        try {
            const found = skillsMod.addPath(argv.addSkill);
            found.forEach((s) => ui.success(`Skill "${s.name}" registrada (${s.root})`));
        } catch (err) {
            ui.error(err.message);
            process.exitCode = 1;
        }
        return;
    }

    const cwd = process.cwd();
    const cfg = store.config.get();
    const skills = skillsMod.discover(cwd);
    const only = argv.skill ? String(argv.skill).split(",").map((s) => s.trim()).filter(Boolean) : null;

    // Sesión: nueva o la última de esta carpeta
    let data = null;
    if (argv.continue) {
        const last = store.sessions.list().find((s) => s.cwd === cwd);
        if (last) data = store.sessions.load(last.id);
    }
    const session = new Session({
        cwd,
        modelRef: argv.model || (data && data.modelRef) || cfg.model,
        skills,
        only,
        data,
    });

    const prompt = (argv.prompt || []).join(" ").trim();

    // ── Sin interfaz ────────────────────────────────────────────────────────
    if (argv.print) {
        if (!prompt) {
            ui.error('Falta el prompt: pcake ai -p "tu pregunta"');
            process.exitCode = 1;
            return;
        }
        const err = (s) => process.stderr.write(s + "\n");
        try {
            await session.send(prompt, {
                text: (d) => process.stdout.write(d),
                toolCall: ({ name }) => err(T.fg(theme.muted, `\n◆ ${name}`)),
                toolResult: (id, r) => {
                    if (r.hidden) return;
                    err(T.fg(r.status === "ok" ? theme.muted : theme.warn, `  ${r.status === "ok" ? "✓" : "✗"} ${r.summary || ""}`));
                    if (r.model) {
                        const R = require("../../lib/src/ai/model3d/render");
                        const m = r.model;
                        R.toLines(R.rasterize(m.scene, { w: 56, h: 40, yaw: m.yaw, pitch: m.pitch })).forEach((l) => err("    " + l));
                        err(T.fg(theme.faint, `    ${m.info}`));
                    }
                },
                askPermission: async (req) => {
                    if (argv.yes) return { decision: "once" };
                    err(T.fg(theme.warn, `  ▲ ${req.title}: necesita permiso (usa --yes para permitirlo)`));
                    return { decision: "deny", reason: "modo sin interfaz sin --yes" };
                },
                notice: (t) => err(T.fg(theme.warn, t)),
                turnEnd: () => process.stdout.write("\n"),
            });
        } catch (e) {
            ui.error(e.message);
            process.exitCode = 1;
        }
        return;
    }

    // ── Interfaz completa ───────────────────────────────────────────────────
    if (!process.stdin.isTTY || !process.stdout.isTTY) {
        ui.error('pcake ai necesita una terminal interactiva. Para scripts usa: pcake ai -p "…"');
        process.exitCode = 1;
        return;
    }
    const { App } = require("../../lib/src/ai/tui/app");
    const app = new App({ session, skills, initialPrompt: prompt });
    await app.run();
};
