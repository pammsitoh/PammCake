const fs = require("fs");
const path = require("path");
const ui = require("../../lib/src/ui");

// `pcake` sin comando: portada animada + lista de comandos.
exports.command = "$0";
exports.desc = false; // no aparece en --help
exports.builder = {};

exports.handler = async function (argv) {
    const unknown = argv._[0];

    await ui.splash();

    if (unknown) {
        ui.error(`Comando "${unknown}" no reconocido.`);
        console.log("");
    }

    // Lista de comandos leída de los propios módulos
    const dir = __dirname;
    const commands = fs.readdirSync(dir)
        .filter((f) => f.endsWith(".js") && f !== "home.js")
        .map((f) => require(path.join(dir, f)))
        .filter((c) => c.desc)
        .map((c) => [`pcake ${c.command}`, c.desc]);

    console.log(`  ${ui.term.fg(ui.theme.muted, "Comandos")}\n`);
    ui.list(commands);
    console.log("");
    ui.rule(46);
    console.log(
        `  ${ui.term.fg(ui.theme.faint, "pcake <comando> --help  para más detalles   ·   --no-anim  sin animaciones")}\n`
    );

    if (unknown) process.exitCode = 1;
};
