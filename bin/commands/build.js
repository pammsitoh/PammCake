const fs = require("fs-extra");
const path = require("path");
const os = require("os");
const archiver = require("archiver");
const { UICompileDir } = require("../../lib/src/compilers/UICompiler");
const ui = require("../../lib/src/ui");

exports.command = "build <project_name>";
exports.desc = "Construir y empaquetar el addon";
exports.builder = {
    zip: {
        type: "boolean",
        alias: "z",
        description: "Exportar como .zip en lugar de .mcaddon",
    },
    fast: {
        type: "boolean",
        alias: "f",
        description: "Build rápido: exporta directamente desde la carpeta de Minecraft",
    },
};

/**
 * Salida (2 líneas):
 *   █▓▒░ pcake build  ·  producción → ./.build/build.mcaddon
 *   ✓ Build listo  ·  UI ✓  ZIP ✓  ·  1.30s  ·  194.7 KB
 */
exports.handler = async function (argv) {
    const job = argv.fast ? fastBuild(argv) : prodBuild(argv);
    await ui.header("build", [
        [argv.fast ? "fast" : "producción", ui.theme.white],
        [" → ", ui.theme.faint],
        [job.outputPath, ui.theme.white],
    ]);
    if (job.error) {
        ui.error(job.error);
        console.log("");
        process.exitCode = 1;
        return;
    }

    const pipe = new ui.Pipeline([["ui", "UI"], ["zip", "ZIP"]]).start();
    try {
        if (job.prepare) await pipe.step("ui", "compilando .pcakeui", job.prepare);
        else pipe.skip("ui");

        const bytes = await pipe.step("zip", "empaquetando", () => createArchive(job.outputPath, job.folders, pipe));
        await pipe.done("Build listo", [["  ·  ", ui.theme.faint], [`${(bytes / 1024).toFixed(1)} KB`, ui.theme.muted]]);
    } catch {
        process.exitCode = 1;
    } finally {
        if (job.cleanup) job.cleanup();
    }
    console.log("");
};

/**
 * Build de producción: empaqueta ./addon/BP y ./addon/RP en un archivo .mcaddon.
 * Los .pcakeui se compilan a un staging temporal; nunca quedan en el proyecto.
 * Guarda el resultado en ./.build/
 */
const prodBuild = (argv) => {
    const outputPath = `./.build/build.${argv.zip ? "zip" : "mcaddon"}`;
    if (!fs.existsSync("./pcake.config.json")) {
        return { outputPath, error: "No se encontró pcake.config.json." };
    }

    // Staging temporal: copia de RP sin .pcakeui + compilados
    const tmpDir  = fs.mkdtempSync(path.join(os.tmpdir(), "pcake-build-"));
    const rpStage = path.join(tmpDir, "RP");

    return {
        outputPath,
        folders: [
            ["./addon/BP", "BP"],
            [rpStage,      "RP"],
        ],
        prepare: async () => {
            fs.mkdirSync("./.build/", { recursive: true });
            await fs.copy("./addon/RP", rpStage, {
                filter: (src) => !src.endsWith(".pcakeui"),
            });
            UICompileDir("./addon/RP", rpStage);
        },
        cleanup: () => fs.removeSync(tmpDir),
    };
};

/**
 * Build rápido: exporta el addon que ya está instalado en Minecraft.
 * Útil para distribuir rápidamente sin pasar por ./addon.
 */
const fastBuild = (argv) => {
    const minecraftPath = path.join(
        os.homedir(),
        "AppData", "Local", "Packages",
        "Microsoft.MinecraftUWP_8wekyb3d8bbwe",
        "LocalState", "games", "com.mojang"
    );

    return {
        outputPath: `./exported.${argv.zip ? "zip" : "mcaddon"}`,
        folders: [
            [path.join(minecraftPath, "development_behavior_packs", `${argv.project_name} - BP`), "BP"],
            [path.join(minecraftPath, "development_resource_packs", `${argv.project_name} - RP`), "RP"],
        ],
    };
};

/**
 * Crea un archivo zip/mcaddon con las carpetas indicadas.
 * Devuelve el tamaño final en bytes.
 *
 * @param {string} outputPath - Ruta del archivo de salida (ej: "./build/addon.mcaddon")
 * @param {[string, string][]} folders - Array de pares [rutaCarpeta, nombreDentroDelZip]
 * @param {import("../../lib/src/ui/pipeline").Pipeline} pipe - para mostrar el progreso
 */
const createArchive = (outputPath, folders, pipe) => new Promise((resolve, reject) => {
    for (const [folderPath, folderName] of folders) {
        if (!fs.existsSync(folderPath)) {
            reject(new Error(`no existe la carpeta ${folderName}: ${folderPath}`));
            return;
        }
    }

    const archive = archiver("zip", { zlib: { level: 9 } });
    const output = fs.createWriteStream(outputPath);

    archive.on("progress", ({ entries }) => {
        if (entries.total > 0) pipe.progress(entries.processed / entries.total, `${entries.processed}/${entries.total} archivos`);
    });
    output.on("close", () => resolve(archive.pointer()));
    archive.on("error", reject);

    archive.pipe(output);
    for (const [folderPath, folderName] of folders) {
        archive.directory(folderPath, folderName);
    }
    archive.finalize();
});
