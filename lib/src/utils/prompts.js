const rl_mod = require("readline");
const T = require("../ui/term");
const D = require("../ui/dither");
const theme = require("../ui/theme");

const pink = (s) => T.fg(theme.pink, s);
const muted = (s) => T.fg(theme.muted, s);
const white = (s) => T.fg(theme.white, s);

function makeRL() {
    return rl_mod.createInterface({ input: process.stdin, output: process.stdout });
}

function title(label, extra = "") {
    console.log(`\n  ${pink("◆")}  ${T.bold(white(label))}${extra}`);
}

function ask(rl, label, hint, defaultValue) {
    const hintPart = hint ? `  ${T.fg(theme.faint, "·")} ${muted(hint)}` : "";
    const defPart = defaultValue ? `${T.fg(theme.faint, "(")}${muted(defaultValue)}${T.fg(theme.faint, ")")}  ` : "";
    title(label, hintPart);
    return new Promise((resolve) =>
        rl.question(`  ${pink("›")}  ${defPart}`, (answer) => {
            resolve(answer.trim() || defaultValue || "");
        })
    );
}

/**
 * Selector con flechas. La opción activa lleva una barra que se disuelve
 * con dither (█▓▒░) y el resto queda atenuado.
 */
async function select(rl, label, options, defaultIndex = 0) {
    title(label);
    console.log(`  ${T.fg(theme.faint, "·")}  ${T.fg(theme.faint, "↑ ↓ para mover  ·  Enter para confirmar")}\n`);

    let current = defaultIndex;
    const lineCount = options.length;
    const bar = T.colorEnabled ? D.rule(4, [theme.white, theme.pink, theme.berry], "out") : ">>";

    const render = (isFirst) => {
        if (!isFirst) {
            rl_mod.moveCursor(process.stdout, 0, -lineCount);
            rl_mod.clearScreenDown(process.stdout);
        }
        options.forEach((opt, i) => {
            const isSelected = i === current;
            const text = isSelected ? T.bold(white(T.strip(opt))) : muted(T.strip(opt));
            const lead = isSelected ? bar : T.fg(theme.faint, "   ·");
            process.stdout.write(`   ${lead}  ${text}\n`);
        });
    };

    render(true);

    return new Promise((resolve) => {
        rl.pause();
        rl_mod.emitKeypressEvents(process.stdin);
        process.stdin.resume(); // evita que el proceso muera con stdin pausado
        if (process.stdin.isTTY) process.stdin.setRawMode(true);
        T.cursor.hide();

        const cleanup = () => {
            process.stdin.removeListener("keypress", onKey);
            if (process.stdin.isTTY) process.stdin.setRawMode(false);
            process.stdin.pause();
            T.cursor.show();
            rl.resume();
        };

        const onKey = (_, key) => {
            if (!key) return;
            if (key.name === "up" || key.name === "k") {
                current = (current - 1 + options.length) % options.length;
                render(false);
            } else if (key.name === "down" || key.name === "j") {
                current = (current + 1) % options.length;
                render(false);
            } else if (key.name === "return") {
                cleanup();
                resolve(current);
            } else if (key.ctrl && key.name === "c") {
                cleanup();
                process.exit(130);
            }
        };

        process.stdin.on("keypress", onKey);
    });
}

async function confirm(rl, label, defaultYes = true) {
    const hint = T.fg(theme.faint, defaultYes ? "  Y/n" : "  y/N");
    title(label, hint);
    const raw = await new Promise((resolve) =>
        rl.question(`  ${pink("›")}  `, (a) => resolve(a.trim().toLowerCase()))
    );
    return raw ? raw.startsWith("y") || raw.startsWith("s") : defaultYes;
}

module.exports = { makeRL, ask, select, confirm };
