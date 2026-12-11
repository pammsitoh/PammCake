/**
 * store.js — todo lo que `pcake ai` guarda en disco, fuera del proyecto.
 *
 *   ~/.pcake/
 *     auth.json        claves de API por proveedor (solo lectura para tu usuario)
 *     config.json      modelo elegido, skills, proveedores propios, esfuerzo
 *     sessions/*.json  conversaciones guardadas
 *
 * PCAKE_HOME cambia la carpeta (útil para pruebas).
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const HOME = process.env.PCAKE_HOME || path.join(os.homedir(), ".pcake");
const AUTH = path.join(HOME, "auth.json");
const CONFIG = path.join(HOME, "config.json");
const SESSIONS = path.join(HOME, "sessions");

function ensureHome() {
    fs.mkdirSync(SESSIONS, { recursive: true });
}

function readJSON(file, fallback) {
    try {
        return JSON.parse(fs.readFileSync(file, "utf8"));
    } catch {
        return fallback;
    }
}

function writeJSON(file, data, mode) {
    ensureHome();
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2), { encoding: "utf8", mode });
    fs.renameSync(tmp, file);
    if (mode) {
        try { fs.chmodSync(file, mode); } catch { /* Windows ignora los permisos POSIX */ }
    }
}

// ─── Claves ──────────────────────────────────────────────────────────────────

const auth = {
    all: () => readJSON(AUTH, {}),
    get: (providerId) => auth.all()[providerId] || null,
    set(providerId, entry) {
        const data = auth.all();
        data[providerId] = entry;
        writeJSON(AUTH, data, 0o600);
    },
    remove(providerId) {
        const data = auth.all();
        delete data[providerId];
        writeJSON(AUTH, data, 0o600);
    },
};

// ─── Configuración ───────────────────────────────────────────────────────────

const DEFAULT_CONFIG = {
    model: null,          // "proveedor/modelo"
    recentModels: [],
    skillPaths: [],       // carpetas de skills (o carpetas que contienen skills)
    disabledSkills: [],   // skills apagadas con /skills (las demás están todas activas)
    effort: null,         // low | medium | high | xhigh | max (solo Anthropic)
    providers: {},        // proveedores propios compatibles con OpenAI
};

const config = {
    get: () => ({ ...DEFAULT_CONFIG, ...readJSON(CONFIG, {}) }),
    update(patch) {
        const next = { ...config.get(), ...patch };
        writeJSON(CONFIG, next);
        return next;
    },
};

// ─── Sesiones ────────────────────────────────────────────────────────────────

const sessions = {
    dir: SESSIONS,
    save(session) {
        ensureHome();
        writeJSON(path.join(SESSIONS, `${session.id}.json`), session);
    },
    load(id) {
        return readJSON(path.join(SESSIONS, `${id}.json`), null);
    },
    /** Lista resumida, la más reciente primero. */
    list() {
        ensureHome();
        return fs.readdirSync(SESSIONS)
            .filter((f) => f.endsWith(".json"))
            .map((f) => readJSON(path.join(SESSIONS, f), null))
            .filter(Boolean)
            .map((s) => ({ id: s.id, title: s.title, cwd: s.cwd, updated: s.updated, count: s.messages.length }))
            .sort((a, b) => b.updated - a.updated);
    },
};

module.exports = { HOME, AUTH, CONFIG, auth, config, sessions, ensureHome };
