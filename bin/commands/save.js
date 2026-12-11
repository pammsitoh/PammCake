const fs = require("fs-extra");
const path = require("path");
const { exec } = require("child_process");
const { promisify } = require("util");
const ui = require("../../lib/src/ui");
const { getMinecraftPathFor } = require("../../lib/src/utils/minecraft");
const { readConfig, addonFoldersExist } = require("../../lib/src/utils/config");

const execAsync = promisify(exec);
const { theme } = ui;

exports.command = "save";
exports.desc = "Guardar proyecto en Minecraft para pruebas";
exports.builder = {
    server: {
        type: "boolean",
        alias: "s",
        description: "Guarda el addon en ./server/ en lugar del Minecraft local",
    }
};

/**
 * Salida (2 líneas):
 *   █▓▒░ pcake save  ·  MiAddon[dev] → Minecraft
 *   ✓ Guardado  ·  TS ✓  BP ✓  RP ✓  ·  0.42s
 */
exports.handler = async function (argv) {
    if (!addonFoldersExist()) {
        await ui.header("save");
        ui.error(`Faltan las carpetas "addon/BP" y "addon/RP".`);
        console.log("");
        process.exitCode = 1;
        return;
    }

    let config;
    try {
        config = readConfig();
    } catch (err) {
        await ui.header("save");
        ui.error(err.message);
        console.log("");
        process.exitCode = 1;
        return;
    }

    const isPreview = config.is_preview === true;
    const basePath = argv.server ? "./server" : getMinecraftPathFor(isPreview);
    const packName = `${config.name}[${config.identifier}]`;
    const target = argv.server
        ? ["./server", theme.white]
        : isPreview ? ["Minecraft Preview", theme.warn] : ["Minecraft", theme.white];

    await ui.header("save", [[packName, theme.white], [" → ", theme.faint], target]);

    const hasTs = fs.existsSync("./tsconfig.json");
    const bpDest = path.join(basePath, "development_behavior_packs", `${packName} - BP`);
    const rpDest = path.join(basePath, "development_resource_packs", `${packName} - RP`);

    const pipe = new ui.Pipeline([["ts", "TS"], ["bp", "BP"], ["rp", "RP"]]).start();
    if (!hasTs) pipe.skip("ts");

    try {
        if (hasTs) {
            // soft: si TypeScript falla, igual copiamos lo último que compiló
            await pipe.step("ts", "compilando TypeScript", async () => {
                try {
                    await execAsync("tsc");
                } catch (err) {
                    const out = (err.stdout || err.message || "").toString();
                    err.lines = out.split("\n").filter((l) => l.trim());
                    throw err;
                }
            }, { soft: true });
        }
        await pipe.step("bp", "copiando Behavior Pack", async () => {
            await fs.remove(bpDest);
            await fs.copy("./addon/BP", bpDest);
        });
        await pipe.step("rp", "copiando Resource Pack", async () => {
            await fs.remove(rpDest);
            await fs.copy("./addon/RP", rpDest);
        });
        await pipe.done("Guardado");
    } catch {
        process.exitCode = 1;
    }

    // Errores de TypeScript, compactos, debajo del resumen
    for (const { step, err } of pipe.errors) {
        if (step.id !== "ts") continue;
        const lines = err.lines || [err.message];
        lines.slice(0, 5).forEach((l) => console.log(`     ${ui.term.fg(theme.warn, l)}`));
        if (lines.length > 5) console.log(`     ${ui.term.fg(theme.muted, `…y ${lines.length - 5} líneas más`)}`);
    }
    console.log("");
};
