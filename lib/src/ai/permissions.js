/**
 * permissions.js — qué puede hacer el agente sin preguntar.
 *
 * Tres niveles:
 *   1. deny   → nunca (reglas de la skill + protecciones de pcake)
 *   2. ask    → se pregunta al usuario: una vez / siempre en esta sesión / no
 *   3. allow  → lectura dentro del proyecto y de la skill
 *
 * Reglas deny con el formato de Claude Code:
 *   Read(**\/.env)   Edit(~/.boxbuild/**)   Bash(boxbuild mcp-headers*)
 */

const os = require("os");
const path = require("path");
const store = require("./store");

const norm = (p) => {
    let s = path.resolve(p).replace(/\\/g, "/");
    if (process.platform === "win32") s = s.toLowerCase();
    return s;
};

/** Glob estilo Claude Code → RegExp sobre rutas normalizadas. */
function globToRegex(glob) {
    let g = glob.trim().replace(/\\/g, "/");
    if (g.startsWith("~/")) g = os.homedir().replace(/\\/g, "/") + g.slice(1);
    if (process.platform === "win32") g = g.toLowerCase();
    let re = "";
    for (let i = 0; i < g.length; i++) {
        const c = g[i];
        if (c === "*" && g[i + 1] === "*") {
            // "**/" = cualquier cantidad de carpetas (incluida ninguna)
            if (g[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i++; }
        } else if (c === "*") re += "[^/]*";
        else if (c === "?") re += "[^/]";
        else re += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
    // Un glob relativo vale en cualquier parte
    return new RegExp((/^[a-z]:\/|^\//.test(g) ? "^" : "(?:^|/)") + re + "$");
}

/** Convierte "Read(x)" → { tool: "Read", arg: "x" } */
const parseRule = (rule) => {
    const m = String(rule).match(/^(\w+)\((.*)\)$/);
    return m ? { tool: m[1], arg: m[2] } : null;
};

const BUILTIN_DENY = [
    "Read(**/.env)",
    "Read(**/.env.*)",
    // las claves de pcake ai no se leen ni se tocan desde el agente
    `Read(${store.HOME.replace(/\\/g, "/")}/**)`,
    `Edit(${store.HOME.replace(/\\/g, "/")}/**)`,
];

class Permissions {
    /**
     * @param {{ cwd: string, skills: Array<{root:string, deny:string[]}> }} opts
     */
    constructor({ cwd, skills = [] }) {
        this.cwd = cwd;
        this.roots = [cwd, ...skills.map((s) => s.root)].map(norm);
        this.projectRoot = norm(cwd);
        this.rules = [...BUILTIN_DENY, ...skills.flatMap((s) => s.deny || [])]
            .map(parseRule)
            .filter(Boolean);
        this.grants = new Set(); // "siempre en esta sesión"
    }

    inside(p, root) {
        const n = norm(p);
        return n === root || n.startsWith(root.endsWith("/") ? root : root + "/");
    }

    /** ¿Ruta dentro del proyecto o de una skill? */
    inRoots(p) {
        return this.roots.some((r) => this.inside(p, r));
    }

    inProject(p) {
        return this.inside(p, this.projectRoot);
    }

    /** Devuelve la regla que bloquea, o null. kind: read | write | bash */
    denied(kind, target) {
        for (const r of this.rules) {
            if (kind === "read" && r.tool === "Read" && globToRegex(r.arg).test(norm(target))) return `Read(${r.arg})`;
            if (kind === "write" && (r.tool === "Edit" || r.tool === "Write") && globToRegex(r.arg).test(norm(target))) return `${r.tool}(${r.arg})`;
            if (kind === "bash" && (r.tool === "Bash" || r.tool === "PowerShell")) {
                const prefix = r.arg.replace(/\*+$/, "").trim().toLowerCase();
                if (prefix && target.toLowerCase().includes(prefix)) return `${r.tool}(${r.arg})`;
            }
        }
        return null;
    }

    granted(key) {
        return this.grants.has(key);
    }

    grant(key) {
        if (key) this.grants.add(key);
    }
}

module.exports = { Permissions, globToRegex, norm };
