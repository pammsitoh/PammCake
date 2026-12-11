/**
 * skills.js — descubre skills (carpetas con SKILL.md).
 *
 * Dónde busca:
 *   - config.skillPaths: rutas a una skill o a una carpeta que contiene skills
 *   - ~/.pcake/skills/<skill>/
 *   - <proyecto>/.pcake/skills/<skill>/
 *
 * Las skills NO van dentro del paquete pammcake: pueden tener información
 * interna de tu equipo y el paquete es público.
 */

const fs = require("fs");
const path = require("path");
const store = require("./store");

function parseFrontmatter(text) {
    const m = text.match(/^---\r?\n([\s\S]*?)\r?\n---\r?\n?/);
    const meta = {};
    if (!m) return { meta, body: text };
    for (const line of m[1].split(/\r?\n/)) {
        const kv = line.match(/^([A-Za-z_-]+):\s*(.*)$/);
        if (kv) meta[kv[1]] = kv[2].replace(/^["']|["']$/g, "");
    }
    return { meta, body: text.slice(m[0].length) };
}

function readSkill(root) {
    const file = path.join(root, "SKILL.md");
    if (!fs.existsSync(file)) return null;
    const { meta, body } = parseFrontmatter(fs.readFileSync(file, "utf8"));

    // Reglas de permisos de la skill (formato de Claude Code)
    let deny = [];
    const settings = path.join(root, "config", "settings.json");
    try {
        const s = JSON.parse(fs.readFileSync(settings, "utf8"));
        deny = (s.permissions && s.permissions.deny) || [];
    } catch { /* la skill no trae reglas */ }

    return {
        name: meta.name || path.basename(root),
        description: meta.description || "",
        root: path.resolve(root),
        file,
        body,
        deny,
    };
}

function candidates(cwd) {
    const out = [];
    const scan = (dir) => {
        if (!dir || !fs.existsSync(dir)) return;
        if (fs.existsSync(path.join(dir, "SKILL.md"))) return out.push(dir);
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
            if (e.isDirectory() && fs.existsSync(path.join(dir, e.name, "SKILL.md"))) out.push(path.join(dir, e.name));
        }
    };
    for (const p of store.config.get().skillPaths || []) scan(p);
    scan(path.join(store.HOME, "skills"));
    scan(path.join(cwd, ".pcake", "skills"));
    return out;
}

/** Todas las skills disponibles (sin duplicados por nombre; gana la primera). */
function discover(cwd = process.cwd()) {
    const seen = new Map();
    for (const dir of candidates(cwd)) {
        const s = readSkill(dir);
        if (s && !seen.has(s.name)) seen.set(s.name, s);
    }
    return [...seen.values()];
}

/** Agrega una ruta de skills a la config. Devuelve las skills encontradas en ella. */
function addPath(p) {
    const abs = path.resolve(p);
    if (!fs.existsSync(abs)) throw new Error(`No existe: ${abs}`);
    const cfg = store.config.get();
    if (!cfg.skillPaths.includes(abs)) store.config.update({ skillPaths: [...cfg.skillPaths, abs] });
    const found = fs.existsSync(path.join(abs, "SKILL.md")) ? [readSkill(abs)] : discover().filter((s) => s.root.startsWith(abs));
    if (!found.length) throw new Error(`No hay ningún SKILL.md en ${abs}`);
    return found;
}

module.exports = { discover, readSkill, addPath, parseFrontmatter };
