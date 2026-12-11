const fs       = require("fs");
const fse      = require("fs-extra");
const path     = require("path");
const { exec } = require("child_process");
const { promisify } = require("util");
const { v4: uuidv4 } = require("uuid");
const ui = require("../../lib/src/ui");
const { makeRL, ask, select, confirm } = require("../../lib/src/utils/prompts");
const CakeManifest = require("../../lib/src/elements/CakeManifest");

const execAsync = promisify(exec);

// ─── Exports ──────────────────────────────────────────────────────────────────

exports.command = "init [project_name]";
exports.desc    = "Inicializar un nuevo proyecto de addon.";
exports.builder = {};

exports.handler = async function (argv) {

    // ── Banner ────────────────────────────────────────────────────────────────
    await ui.splash();
    ui.rule(46);

    const rl = makeRL();
    let projectName, identifier, scriptChoice, installDeps;

    try {

        // 1 ─ Project name
        projectName = argv.project_name
            || await ask(rl, "Project name", null, null);

        if (!projectName) {
            console.log("");
            ui.error("A project name is required.");
            console.log("");
            rl.close();
            return;
        }

        // 2 ─ Identifier
        const defaultId = projectName.toLowerCase().replace(/\s+/g, "_");
        identifier = await ask(
            rl,
            "Identifier",
            "namespace used in your content IDs",
            defaultId
        );

        // 3 ─ Scripting
        scriptChoice = await select(rl, "Scripting support", [
            "None  —  just BP & RP packs",
            "JavaScript",
            "TypeScript  (recommended)",
        ], 0);

        // 4 ─ Install deps
        installDeps = await confirm(rl, "Install dependencies now?", true);

    } catch (err) {
        rl.close();
        throw err;
    }

    rl.close();

    // ── Create: todos los pasos en una sola línea ─────────────────────────────
    //   ░▒▓█▓▒░  Base ✓  Packs ✓  TS ◆  Deps ·   configuring TypeScript
    console.log("");
    const SCRIPT_IDS = [null, "js", "ts"];
    const pipe = new ui.Pipeline([
        ["base", "Base"], ["packs", "Packs"], ["js", "JS"], ["ts", "TS"], ["deps", "Deps"],
    ]).start();
    ["js", "ts"].forEach((id) => { if (SCRIPT_IDS[scriptChoice] !== id) pipe.skip(id); });
    if (!installDeps) pipe.skip("deps");

    try {

        // Base files
        await pipe.step("base", "copying base files", async () => {
            await fse.copy(path.join(__dirname, "../../assets/example_project"), "./");
            fs.writeFileSync(
                "./pcake.config.json",
                JSON.stringify({ name: projectName, identifier }, null, 4)
            );
        });

        // Packs
        await pipe.step("packs", "creating BP & RP packs", async () => {
            createPack(path.join("addon", "BP"), projectName, "data",      "Behaviors", "§b");
            createPack(path.join("addon", "RP"), projectName, "resources", "Resources", "§d");
        });

        // JavaScript
        if (scriptChoice === 1) await pipe.step("js", "configuring JavaScript", async () => {
            addScriptModule(path.join("addon", "BP", "manifest.json"));
            fs.mkdirSync(path.join("addon", "BP", "scripts"), { recursive: true });
            fs.writeFileSync(
                path.join("addon", "BP", "scripts", "index.js"),
                "// your code here...\n",
                "utf8"
            );
        });

        // TypeScript
        if (scriptChoice === 2) await pipe.step("ts", "configuring TypeScript", async () => {
            addScriptModule(path.join("addon", "BP", "manifest.json"));

            const tsConfig = {
                compilerOptions: {
                    module: "ES2020",
                    target: "ES2021",
                    moduleResolution: "Bundler",
                    allowSyntheticDefaultImports: true,
                    outDir: "./addon/BP",
                    rootDir: ".",
                    strict: true,
                    esModuleInterop: true,
                    skipLibCheck: true,
                    resolveJsonModule: true,
                },
                include:  ["./scripts/**/*.ts"],
                exclude:  ["node_modules", "**/*.spec.ts"],
            };

            fs.writeFileSync("./tsconfig.json", JSON.stringify(tsConfig, null, 4), "utf8");
            fs.mkdirSync("./scripts", { recursive: true });
            fs.writeFileSync("./scripts/index.ts", "// your code here...\n", "utf8");

            const pkg = JSON.parse(fs.readFileSync("./package.json", "utf8"));
            pkg.scripts        = pkg.scripts || {};
            pkg.scripts.build  = "tsc && pcake build addon";
            fs.writeFileSync("./package.json", JSON.stringify(pkg, null, 4), "utf8");

        });

        // Dependencies
        if (installDeps) await pipe.step("deps", "installing dependencies", async () => {
            await execAsync("npm install @minecraft/server");
            if (scriptChoice === 2) {
                await execAsync("npm install --save-dev typescript");
            }
        });

        // ── Done ──────────────────────────────────────────────────────────────
        await pipe.done(`${projectName} listo`, [["  ·  ", ui.theme.faint], [identifier, ui.theme.pink]]);
        const next = [];
        if (!installDeps) next.push(["npm install"]);
        next.push(["pcake watch"], ["pcake save"]);
        const sep = ui.term.fg(ui.theme.faint, "  ·  ");
        console.log(`    ${ui.term.fg(ui.theme.faint, "siguiente")}  ${next.map(([c]) => ui.term.fg(ui.theme.pink, c)).join(sep)}\n`);

    } catch {
        // el pipeline ya mostró el error en su línea
        console.log("");
        process.exitCode = 1;
    }
};

// ─── Helpers ──────────────────────────────────────────────────────────────────

/**
 * Inserta el módulo de scripting y la dependencia @minecraft/server
 * directamente en el manifest.json del BP.
 * @param {string} manifestPath
 */
function addScriptModule(manifestPath) {
    const manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));

    manifest.modules.push({
        type: "script",
        uuid: uuidv4(),
        version: [1, 0, 0],
        language: "javascript",
        entry: "scripts/index.js",
    });

    if (!manifest.dependencies) manifest.dependencies = [];
    manifest.dependencies.push({
        module_name: "@minecraft/server",
        version: "2.4.0",
    });

    fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 4), "utf8");
}

/**
 * Crea una carpeta de pack (BP o RP) con manifest.json,
 * archivos de idioma e ícono.
 *
 * @param {string} packPath
 * @param {string} projectName
 * @param {"data"|"resources"} moduleType
 * @param {string} packLabel
 * @param {string} colorCode
 */
function createPack(packPath, projectName, moduleType, packLabel, colorCode) {
    fs.mkdirSync(packPath, { recursive: true });

    if (fs.existsSync(path.join(packPath, "manifest.json"))) {
        return; // ya existe, el spinner padre reportará
    }

    const manifest = new CakeManifest();
    manifest.base.modules[0].type = moduleType;
    manifest.setVersion([1, 0, 0]);
    fs.writeFileSync(
        path.join(packPath, "manifest.json"),
        JSON.stringify(manifest.base, null, 4)
    );

    const textsPath = path.join(packPath, "texts");
    fs.mkdirSync(textsPath, { recursive: true });
    fs.writeFileSync(
        path.join(textsPath, "languages.json"),
        JSON.stringify(["en_US"], null, 4)
    );
    fs.writeFileSync(
        path.join(textsPath, "en_US.lang"),
        `pack.name=${projectName} ${packLabel}\npack.description=${colorCode}Initialized with PCake`
    );

    fs.copyFileSync(
        path.join(__dirname, "../../assets/pack_icon.png"),
        path.join(packPath, "pack_icon.png")
    );
}
