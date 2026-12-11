const fs = require("fs-extra");
const ui = require("../../lib/src/ui");
const { AddonManager } = require("gumaddon");
const addScripts = require("../../lib/src/adds/addScripts");
const AddModule = require("../../lib/src/adds/addModule");
const addTypescript = require("../../lib/src/adds/addTypescript");

exports.command = "add <thing>";
exports.desc = "Agregar un paquete o módulo al proyecto";
exports.builder = {};

exports.handler = async function (argv) {
    if (!argv.thing) return;

    await ui.header("add", argv.thing);
    const addon = new AddonManager("./addon");

    if (!fs.existsSync("./addon/BP") || !fs.existsSync("./addon/RP")) {
        ui.error(`Asegúrate de que existan las carpetas "addon/BP" y "addon/RP".`);
        console.log("");
        process.exitCode = 1;
        return;
    }

    try {
        if (argv.thing === "scripts") {
            await addScripts(addon);
        } else if (argv.thing === "typescript") {
            await addTypescript(addon);
        } else {
            await AddModule(addon, argv.thing);
        }
    } catch (error) {
        ui.error(error.message);
        process.exitCode = 1;
    }
};
