const fs     = require("fs");
const path   = require("path");
const ui     = require("../../lib/src/ui");
const { makeRL, select } = require("../../lib/src/utils/prompts");
const { readConfig }     = require("../../lib/src/utils/config");

// Auto-discover all creators from lib/src/creators/
const creatorsDir = path.join(__dirname, "../../lib/src/creators");
const creators = fs.readdirSync(creatorsDir)
    .filter(f => f.endsWith(".js"))
    .map(f => require(path.join(creatorsDir, f)));

exports.command = "create [type]";
exports.desc    = "Crear un nuevo elemento para el addon.";
exports.builder = {};

exports.handler = async function (argv) {
    // Resolve namespace: config.namespace → config.identifier → "example"
    let namespace = "example";
    try {
        const config = readConfig();
        namespace = config.namespace || config.identifier || "example";
    } catch {
        // Not inside a pcake project — use default namespace
    }

    if (argv.type === "list") {
        await ui.header("create", "elementos disponibles");
        ui.list(creators.map(c => [c.type, c.description]));
        console.log("");
        return;
    }

    let creator;
    if (argv.type) {
        creator = creators.find(c => c.type === argv.type);
        if (!creator) {
            console.log("");
            ui.error(`Tipo "${argv.type}" no reconocido.`);
            ui.info(`Disponibles: ${creators.map(c => c.type).join(", ")}`);
            console.log("");
            process.exitCode = 1;
            return;
        }
    }

    // Una sola línea de encabezado: tipo (si ya se sabe) + namespace
    const ns = [["namespace ", ui.theme.faint], [namespace, ui.theme.white]];
    await ui.header("create", creator ? [[creator.label, ui.theme.white], ["  ·  ", ui.theme.faint], ...ns] : ns);

    const rl = makeRL();

    try {
        if (!creator) {
            const idx = await select(
                rl,
                "¿Qué quieres crear?",
                creators.map(c => `${c.label.padEnd(18)} ${c.description}`),
                0
            );
            creator = creators[idx];
        }

        const answers = await creator.wizard(rl, namespace);
        rl.close();

        const result = await creator.create(answers, namespace);
        const files  = Array.isArray(result) ? result : [result];

        console.log("");
        await ui.done(`${creator.label} creado`, [], files);

    } catch (err) {
        rl.close();
        console.log("");
        ui.error(err.message);
        console.log("");
        process.exitCode = 1;
    }
};
