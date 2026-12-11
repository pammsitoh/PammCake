/**
 * prompt.js — prompt del sistema de `pcake ai`.
 *
 * Se mantiene estable durante la sesión (nada de horas ni ids) para que la
 * caché de prompts del proveedor funcione.
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const { SHELL } = require("./tools");

const PROJECT_FILES = ["AGENTS.md", "PCAKE.md", "CLAUDE.md"];

function projectInfo(cwd) {
    const lines = [];
    try {
        const cfg = JSON.parse(fs.readFileSync(path.join(cwd, "pcake.config.json"), "utf8"));
        lines.push(`- Proyecto pcake: ${cfg.name} (identifier: ${cfg.identifier}${cfg.is_preview ? ", Minecraft Preview" : ""})`);
    } catch {
        lines.push("- No hay pcake.config.json en esta carpeta (no es un proyecto pcake, o aún no se creó).");
    }
    if (fs.existsSync(path.join(cwd, "tsconfig.json"))) lines.push("- Usa TypeScript (tsconfig.json).");
    if (fs.existsSync(path.join(cwd, ".git"))) lines.push("- Es un repositorio git.");
    return lines.join("\n");
}

function projectInstructions(cwd) {
    for (const f of PROJECT_FILES) {
        const p = path.join(cwd, f);
        if (fs.existsSync(p)) {
            const text = fs.readFileSync(p, "utf8").slice(0, 20000);
            return `\n# Instrucciones del proyecto (${f})\n\n${text}\n`;
        }
    }
    return "";
}

/**
 * @param {{ cwd: string, skills: object[] }} opts  skills: las activas (todas van enteras en el prompt)
 */
function buildSystemPrompt({ cwd, skills = [] }) {
    const today = new Date().toISOString().slice(0, 10);

    let p = `Eres pcake ai, el agente de PammCake (pcake), una CLI para crear addons de Minecraft Bedrock. Trabajas en la terminal del usuario, sobre los archivos de su proyecto, usando herramientas.

# Cómo trabajar
- Responde en el idioma del usuario (por defecto, español). Sé breve y directo: la interfaz muestra Markdown en una terminal.
- Antes de cambiar algo, míralo: lee los archivos antes de editarlos y prefiere edit_file a reescribir archivos enteros.
- En tareas de varios pasos, mantén la lista de tareas con todo_write.
- Cuando crees o cambies un modelo de Blockbench, míralo con view_model: el usuario lo ve girando en el chat y tú recibes sus vistas para revisarlo.
- Si tienes las herramientas minecraft_*, el usuario conectó su mundo con /minecraft: úsalas para probar en el juego lo que haces (reload tras pcake save, summon, give, comprobar el chat). Si no está conectado, dile que escriba /connect localhost:<puerto> en el juego.
- Verifica lo que haces: compila (tsc), corre los validadores, vuelve a leer lo escrito. Al terminar di qué verificaste y qué tiene que probar el usuario en el juego: tú no puedes abrir Minecraft.
- Algunas acciones piden permiso al usuario. Si te lo niega, no busques otro camino para lo mismo: pregúntale qué prefiere.
- Nunca leas ni muestres secretos (.env, claves de API, ~/.pcake). No pidas claves en el chat.
- Para probar en el juego se usa \`pcake save\` (o \`npm run save\`); \`pcake build\` genera el .mcaddon. No ejecutes \`pcake watch\` ni otros procesos que no terminan: díselo al usuario para que lo corra él.

# Entorno
- Carpeta del proyecto: ${cwd.replace(/\\/g, "/")}
- Sistema: ${os.platform()} · shell de la herramienta bash: ${SHELL.name}
- Fecha: ${today}
${projectInfo(cwd)}
`;
    p += projectInstructions(cwd);

    if (skills.length) {
        const names = skills.map((s) => s.name).join(", ");
        p += `
# Tu skill (${skills.length === 1 ? names : `una sola, formada por ${skills.length} partes: ${names}`})
${skills.length > 1 ? "Estas partes son UNA sola skill: síguelas todas a la vez como tu forma de trabajar. Cada parte cubre un área (crear addons, reglas de Bedrock, guías, UI, pcake...); en cada tarea aplica todas las que la toquen. Si dos partes se contradicen, manda la más específica para lo que estás haciendo; si no está claro, pregunta.\n" : "Síguela como tu forma de trabajar.\n"}Las rutas relativas que menciona cada parte (references/, scripts/, assets/…) parten de SU carpeta, indicada en cada una: léelas con read_file usando la ruta completa cuando las necesites.
Las rutas relativas que menciona una skill (references/, scripts/, assets/…) parten de SU carpeta, indicada en cada una: léelas con read_file usando la ruta completa cuando las necesites.
`;
        for (const s of skills) {
            p += `
════════ Parte: ${s.name} ════════
Carpeta: ${s.root.replace(/\\/g, "/")}

${s.body.trim()}
`;
        }
    }
    return p;
}

module.exports = { buildSystemPrompt };
