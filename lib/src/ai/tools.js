/**
 * tools.js — herramientas del agente.
 *
 * Cada herramienta:
 *   name, description, input_schema      → lo que ve el modelo
 *   permission(input, ctx)               → null (no pregunta) o { title, detail, key, always }
 *   run(input, ctx)                      → { content, display }
 *     content: texto (o bloques) para el modelo
 *     display: { summary, lines?, status? } para la interfaz
 *
 * ctx: { cwd, perms, session, signal, skills, imagesOk }
 */

const fs = require("fs");
const fsp = require("fs/promises");
const path = require("path");
const { spawn, execFileSync } = require("child_process");

const MAX_OUTPUT = 30000;
const IGNORED_DIRS = new Set(["node_modules", ".git", ".build", "dist", "__pycache__", ".venv"]);
const IMAGE_TYPES = { ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".gif": "image/gif", ".webp": "image/webp" };

class ToolError extends Error {}

// ─── utilidades ──────────────────────────────────────────────────────────────

const resolvePath = (ctx, p) => path.resolve(ctx.cwd, String(p || "."));
const rel = (ctx, p) => {
    const r = path.relative(ctx.cwd, p);
    return (r && !r.startsWith("..") ? r : p).replace(/\\/g, "/");
};

function clip(text, max = MAX_OUTPUT) {
    if (text.length <= max) return text;
    const head = Math.floor(max / 3);
    return `${text.slice(0, head)}\n\n… [${text.length - max} caracteres omitidos] …\n\n${text.slice(-(max - head))}`;
}

function globToRegex(pattern) {
    let re = "";
    const g = pattern.replace(/\\/g, "/");
    for (let i = 0; i < g.length; i++) {
        const c = g[i];
        if (c === "*" && g[i + 1] === "*") {
            if (g[i + 2] === "/") { re += "(?:.*/)?"; i += 2; } else { re += ".*"; i++; }
        } else if (c === "*") re += "[^/]*";
        else if (c === "?") re += "[^/]";
        else if (c === "{") {
            const end = g.indexOf("}", i);
            re += `(?:${g.slice(i + 1, end).split(",").map((x) => x.replace(/[.+^$()|[\]\\]/g, "\\$&")).join("|")})`;
            i = end;
        } else re += c.replace(/[.+^$()|[\]\\]/g, "\\$&");
    }
    return new RegExp(`^${re}$`, process.platform === "win32" ? "i" : "");
}

/** Recorre archivos (sin node_modules/.git), hasta `limit`. */
async function walk(root, onFile, { limit = 5000, signal } = {}) {
    let count = 0;
    const stack = [root];
    while (stack.length) {
        if (signal && signal.aborted) return;
        const dir = stack.pop();
        let entries;
        try { entries = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
        for (const e of entries) {
            const full = path.join(dir, e.name);
            if (e.isDirectory()) {
                if (!IGNORED_DIRS.has(e.name)) stack.push(full);
            } else if (e.isFile()) {
                if (++count > limit) return;
                if ((await onFile(full)) === false) return;
            }
        }
    }
}

const isBinary = (buf) => buf.subarray(0, 8000).includes(0);

/** Validación mínima del esquema (required + tipos básicos). */
function validate(schema, input) {
    if (!input || typeof input !== "object" || input.__invalid_json !== undefined) return "la entrada no es JSON válido";
    for (const k of schema.required || []) {
        if (input[k] === undefined || input[k] === null) return `falta el campo "${k}"`;
    }
    for (const [k, v] of Object.entries(input)) {
        const def = (schema.properties || {})[k];
        if (!def || !def.type) continue;
        const t = Array.isArray(v) ? "array" : typeof v;
        const want = def.type === "integer" ? "number" : def.type;
        if (t !== want) return `"${k}" debería ser ${def.type}`;
    }
    return null;
}

// Permisos comunes de rutas
function readPermission(ctx, p, what) {
    const deny = ctx.perms.denied("read", p);
    if (deny) throw new ToolError(`Bloqueado por la regla ${deny}. No intentes leerlo por otro camino.`);
    if (ctx.perms.inRoots(p)) return null;
    return { title: `${what} fuera del proyecto`, detail: p, key: `read:${path.dirname(p)}`, always: true };
}

function writePermission(ctx, p, verb, detailLines) {
    const deny = ctx.perms.denied("write", p);
    if (deny) throw new ToolError(`Bloqueado por la regla ${deny}.`);
    const outside = !ctx.perms.inProject(p);
    return {
        title: `${verb} ${rel(ctx, p)}`,
        detail: detailLines,
        warn: outside ? "Está FUERA de la carpeta del proyecto." : null,
        key: outside ? null : "write", // "siempre" = todas las ediciones dentro del proyecto
        always: !outside,
    };
}

// ─── shell ───────────────────────────────────────────────────────────────────

const SHELL = (() => {
    if (process.platform !== "win32") return { cmd: process.env.SHELL || "/bin/bash", args: (c) => ["-c", c], name: "bash" };
    const gitBash = ["C:/Program Files/Git/bin/bash.exe", "C:/Program Files (x86)/Git/bin/bash.exe"].find((p) => fs.existsSync(p));
    if (gitBash) return { cmd: gitBash, args: (c) => ["-c", c], name: "Git Bash" };
    return { cmd: "powershell.exe", args: (c) => ["-NoProfile", "-NonInteractive", "-Command", c], name: "PowerShell" };
})();

function killTree(child) {
    if (!child || child.exitCode !== null) return;
    try {
        if (process.platform === "win32") execFileSync("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
        else child.kill("SIGKILL");
    } catch { /* ya terminó */ }
}

// ─── definiciones ────────────────────────────────────────────────────────────

const tools = [];
const def = (t) => tools.push(t);

def({
    name: "read_file",
    description: "Read a text file (returns numbered lines) or an image (png/jpg/gif/webp, so you can look at textures and renders). Paths are relative to the project folder or absolute. Use offset/limit for long files.",
    input_schema: {
        type: "object",
        properties: {
            path: { type: "string", description: "File path" },
            offset: { type: "integer", description: "First line to read, 1-based" },
            limit: { type: "integer", description: "Max lines (default 2000)" },
        },
        required: ["path"],
    },
    permission: (i, ctx) => readPermission(ctx, resolvePath(ctx, i.path), "Leer"),
    async run(i, ctx) {
        const p = resolvePath(ctx, i.path);
        const stat = await fsp.stat(p).catch(() => null);
        if (!stat) throw new ToolError(`No existe: ${i.path}`);
        if (stat.isDirectory()) throw new ToolError(`${i.path} es una carpeta; usa list_dir.`);

        const ext = path.extname(p).toLowerCase();
        if (IMAGE_TYPES[ext]) {
            if (stat.size > 4 * 1024 * 1024) throw new ToolError("Imagen demasiado grande (>4 MB).");
            const summary = `${rel(ctx, p)}  imagen ${(stat.size / 1024).toFixed(1)} KB`;
            if (!ctx.imagesOk) {
                return { content: `[Imagen ${rel(ctx, p)}: este proveedor no recibe imágenes en resultados de herramientas]`, display: { summary } };
            }
            const data = (await fsp.readFile(p)).toString("base64");
            return {
                content: [
                    { type: "image", source: { type: "base64", media_type: IMAGE_TYPES[ext], data } },
                    { type: "text", text: `Imagen ${rel(ctx, p)}` },
                ],
                display: { summary },
            };
        }

        const buf = await fsp.readFile(p);
        if (isBinary(buf)) return { content: `[archivo binario, ${buf.length} bytes]`, display: { summary: `${rel(ctx, p)}  binario` } };
        const lines = buf.toString("utf8").split(/\r?\n/);
        const start = Math.max(1, i.offset || 1);
        const end = Math.min(lines.length, start - 1 + (i.limit || 2000));
        const body = lines.slice(start - 1, end)
            .map((l, k) => `${String(start + k).padStart(6)}\t${l.length > 2000 ? l.slice(0, 2000) + "…" : l}`)
            .join("\n");
        ctx.session.readFiles.set(path.normalize(p), stat.mtimeMs);
        const more = end < lines.length ? `\n\n[${lines.length - end} líneas más; usa offset=${end + 1}]` : "";
        return { content: (body || "[archivo vacío]") + more, display: { summary: `${rel(ctx, p)}  ${end - start + 1} líneas` } };
    },
});

def({
    name: "write_file",
    description: "Create or overwrite a file with the given content. For existing files prefer edit_file; if you overwrite one, read it first.",
    input_schema: {
        type: "object",
        properties: { path: { type: "string" }, content: { type: "string" } },
        required: ["path", "content"],
    },
    permission(i, ctx) {
        const p = resolvePath(ctx, i.path);
        const lines = String(i.content).split("\n");
        const preview = lines.slice(0, 12).map((l) => `+ ${l}`);
        if (lines.length > 12) preview.push(`  … ${lines.length - 12} líneas más`);
        const exists = fs.existsSync(p);
        return writePermission(ctx, p, exists ? "Sobrescribir" : "Crear", preview);
    },
    async run(i, ctx) {
        const p = resolvePath(ctx, i.path);
        const exists = fs.existsSync(p);
        if (exists && !ctx.session.readFiles.has(path.normalize(p))) {
            throw new ToolError(`${i.path} ya existe y no lo has leído. Léelo primero (o usa edit_file).`);
        }
        await fsp.mkdir(path.dirname(p), { recursive: true });
        await fsp.writeFile(p, i.content, "utf8");
        ctx.session.readFiles.set(path.normalize(p), (await fsp.stat(p)).mtimeMs);
        ctx.session.touch(rel(ctx, p), exists ? "M" : "A");
        const n = String(i.content).split("\n").length;
        return { content: `${exists ? "Sobrescrito" : "Creado"} ${rel(ctx, p)} (${n} líneas)`, display: { summary: `${rel(ctx, p)}  +${n} líneas` } };
    },
});

def({
    name: "edit_file",
    description: "Replace an exact string in a file. old_string must appear exactly once unless replace_all is true; include enough context to make it unique. Read the file first.",
    input_schema: {
        type: "object",
        properties: {
            path: { type: "string" },
            old_string: { type: "string" },
            new_string: { type: "string" },
            replace_all: { type: "boolean" },
        },
        required: ["path", "old_string", "new_string"],
    },
    permission(i, ctx) {
        const p = resolvePath(ctx, i.path);
        const diff = [
            ...String(i.old_string).split("\n").slice(0, 8).map((l) => `- ${l}`),
            ...String(i.new_string).split("\n").slice(0, 8).map((l) => `+ ${l}`),
        ];
        return writePermission(ctx, p, "Editar", diff);
    },
    async run(i, ctx) {
        const p = resolvePath(ctx, i.path);
        if (!fs.existsSync(p)) throw new ToolError(`No existe: ${i.path}`);
        const seen = ctx.session.readFiles.get(path.normalize(p));
        if (seen === undefined) throw new ToolError(`Lee ${i.path} con read_file antes de editarlo.`);
        const stat = await fsp.stat(p);
        if (stat.mtimeMs > seen + 1) throw new ToolError(`${i.path} cambió desde que lo leíste. Vuelve a leerlo.`);
        if (i.old_string === i.new_string) throw new ToolError("old_string y new_string son iguales.");

        const raw = await fsp.readFile(p, "utf8");
        // Respeta finales de línea CRLF si el archivo los usa
        const crlf = raw.includes("\r\n");
        const text = crlf ? raw.replace(/\r\n/g, "\n") : raw;
        const oldS = i.old_string.replace(/\r\n/g, "\n");
        const newS = i.new_string.replace(/\r\n/g, "\n");
        const count = text.split(oldS).length - 1;
        if (count === 0) throw new ToolError("old_string no aparece en el archivo. Revisa espacios e indentación.");
        if (count > 1 && !i.replace_all) throw new ToolError(`old_string aparece ${count} veces. Agrega contexto o usa replace_all.`);

        const next = i.replace_all ? text.split(oldS).join(newS) : text.replace(oldS, () => newS);
        await fsp.writeFile(p, crlf ? next.replace(/\n/g, "\r\n") : next, "utf8");
        ctx.session.readFiles.set(path.normalize(p), (await fsp.stat(p)).mtimeMs);
        ctx.session.touch(rel(ctx, p), "M");

        const minus = oldS.split("\n"), plus = newS.split("\n");
        const lines = [...minus.slice(0, 6).map((l) => `- ${l}`), ...plus.slice(0, 6).map((l) => `+ ${l}`)];
        return {
            content: `Editado ${rel(ctx, p)}${i.replace_all ? ` (${count} reemplazos)` : ""}`,
            display: { summary: `${rel(ctx, p)}  -${minus.length} +${plus.length}`, lines },
        };
    },
});

def({
    name: "list_dir",
    description: "List the entries of a folder (folders end with /).",
    input_schema: { type: "object", properties: { path: { type: "string" } } },
    permission: (i, ctx) => readPermission(ctx, resolvePath(ctx, i.path), "Listar"),
    async run(i, ctx) {
        const p = resolvePath(ctx, i.path);
        const entries = await fsp.readdir(p, { withFileTypes: true }).catch(() => null);
        if (!entries) throw new ToolError(`No existe la carpeta: ${i.path || "."}`);
        const list = entries
            .sort((a, b) => (b.isDirectory() - a.isDirectory()) || a.name.localeCompare(b.name))
            .map((e) => e.name + (e.isDirectory() ? "/" : ""));
        return { content: list.join("\n") || "[vacía]", display: { summary: `${rel(ctx, p) || "."}  ${list.length} entradas` } };
    },
});

def({
    name: "glob",
    description: "Find files by glob pattern, e.g. \"addon/BP/**/*.json\" or \"**/*.{ts,js}\". Skips node_modules and .git.",
    input_schema: {
        type: "object",
        properties: { pattern: { type: "string" }, path: { type: "string", description: "Folder to search (default: project)" } },
        required: ["pattern"],
    },
    permission: (i, ctx) => readPermission(ctx, resolvePath(ctx, i.path), "Buscar"),
    async run(i, ctx) {
        const root = resolvePath(ctx, i.path);
        const re = globToRegex(i.pattern);
        const found = [];
        await walk(root, (f) => {
            const r = path.relative(root, f).replace(/\\/g, "/");
            if (re.test(r)) found.push(r);
            return found.length < 500;
        }, { signal: ctx.signal, limit: 50000 });
        found.sort();
        return {
            content: found.length ? found.join("\n") + (found.length >= 500 ? "\n[máx. 500 resultados]" : "") : "Sin resultados.",
            display: { summary: `${i.pattern}  ${found.length} archivos` },
        };
    },
});

def({
    name: "grep",
    description: "Search file contents with a JavaScript regular expression. Returns path:line: text. Use glob to filter files (e.g. \"**/*.ts\").",
    input_schema: {
        type: "object",
        properties: {
            pattern: { type: "string" },
            path: { type: "string" },
            glob: { type: "string" },
            ignore_case: { type: "boolean" },
        },
        required: ["pattern"],
    },
    permission: (i, ctx) => readPermission(ctx, resolvePath(ctx, i.path), "Buscar"),
    async run(i, ctx) {
        const root = resolvePath(ctx, i.path);
        let re;
        try { re = new RegExp(i.pattern, i.ignore_case ? "i" : ""); } catch (e) { throw new ToolError(`Regex inválida: ${e.message}`); }
        const filter = i.glob ? globToRegex(i.glob) : null;
        const hits = [];
        let files = 0;
        await walk(root, async (f) => {
            const r = path.relative(root, f).replace(/\\/g, "/");
            if (filter && !filter.test(r)) return true;
            if (ctx.perms.denied("read", f)) return true;
            const st = await fsp.stat(f).catch(() => null);
            if (!st || st.size > 2 * 1024 * 1024) return true;
            const buf = await fsp.readFile(f).catch(() => null);
            if (!buf || isBinary(buf)) return true;
            let hit = false;
            buf.toString("utf8").split(/\r?\n/).forEach((line, n) => {
                if (hits.length < 300 && re.test(line)) {
                    hits.push(`${r}:${n + 1}: ${line.trim().slice(0, 300)}`);
                    hit = true;
                }
            });
            if (hit) files++;
            return hits.length < 300;
        }, { signal: ctx.signal, limit: 50000 });
        return {
            content: hits.length ? hits.join("\n") + (hits.length >= 300 ? "\n[máx. 300 coincidencias]" : "") : "Sin coincidencias.",
            display: { summary: `/${i.pattern}/  ${hits.length} en ${files} archivos` },
        };
    },
});

def({
    name: "bash",
    description: `Run a shell command in the project folder (shell: ${SHELL.name}). Use it for pcake (save, build, create), npm, tsc, git and the skill's Python scripts. Never run long-running watchers like \`pcake watch\`. Default timeout 2 min (max 10). For a command that waits for the user to decide (like a skill's preview with Approve / Deny buttons), set timeout_ms to 600000 and tell the user before running it; if it times out, offer to open it again.`,
    input_schema: {
        type: "object",
        properties: {
            command: { type: "string" },
            description: { type: "string", description: "Short description of what it does, in the user's language" },
            timeout_ms: { type: "integer" },
        },
        required: ["command"],
    },
    permission(i, ctx) {
        const deny = ctx.perms.denied("bash", i.command);
        if (deny) throw new ToolError(`Bloqueado por la regla ${deny}.`);
        const first = i.command.trim().split(/\s+/).slice(0, 2).join(" ");
        const secret = /(^|[\s'"/\\])\.env(\.|\b)/.test(i.command);
        return {
            title: i.description || "Ejecutar comando",
            detail: [`$ ${i.command}`],
            warn: secret ? "El comando menciona .env: puede exponer secretos." : null,
            key: secret ? null : `bash:${first}`,
            always: !secret,
            alwaysLabel: `siempre "${first}…" en esta sesión`,
        };
    },
    run(i, ctx) {
        const timeout = Math.min(Math.max(i.timeout_ms || 120000, 1000), 600000);
        return new Promise((resolve, reject) => {
            let out = "";
            const child = spawn(SHELL.cmd, SHELL.args(i.command), {
                cwd: ctx.cwd,
                env: { ...process.env, PCAKE_AI: "1", FORCE_COLOR: "0", NO_COLOR: "1" },
                windowsHide: true,
            });
            const add = (d) => { out += d.toString(); if (out.length > MAX_OUTPUT * 4) out = out.slice(-MAX_OUTPUT * 2); };
            child.stdout.on("data", add);
            child.stderr.on("data", add);
            const timer = setTimeout(() => { killTree(child); out += `\n[cortado: pasó el límite de ${timeout / 1000}s]`; }, timeout);
            const onAbort = () => killTree(child);
            if (ctx.signal) ctx.signal.addEventListener("abort", onAbort, { once: true });
            child.on("error", (e) => { clearTimeout(timer); reject(new ToolError(`No se pudo ejecutar: ${e.message}`)); });
            child.on("close", (code) => {
                clearTimeout(timer);
                if (ctx.signal) ctx.signal.removeEventListener("abort", onAbort);
                const text = clip(out.trim()) || "(sin salida)";
                const tail = out.trim().split(/\r?\n/).filter(Boolean).slice(-3);
                resolve({
                    content: `${text}\n\n[exit ${code}]`,
                    isError: code !== 0,
                    display: { summary: `${i.description || i.command}  exit ${code}`, lines: code !== 0 ? tail : undefined },
                });
            });
        });
    },
});

def({
    name: "web_fetch",
    description: "Fetch a web page or API URL and return its text (HTML is converted to plain text, max ~20k chars).",
    input_schema: { type: "object", properties: { url: { type: "string" } }, required: ["url"] },
    permission(i) {
        let host = "";
        try { host = new URL(i.url).host; } catch { throw new ToolError("URL inválida."); }
        return { title: `Abrir ${host}`, detail: [i.url], key: `web:${host}`, always: true, alwaysLabel: `siempre ${host} en esta sesión` };
    },
    async run(i, ctx) {
        const res = await fetch(i.url, { signal: ctx.signal, redirect: "follow", headers: { "user-agent": "pcake-ai" } })
            .catch((e) => { throw new ToolError(`No se pudo abrir: ${e.message}`); });
        let text = await res.text();
        if (/html/i.test(res.headers.get("content-type") || "")) {
            text = text
                .replace(/<(script|style|noscript|svg)[\s\S]*?<\/\1>/gi, "")
                .replace(/<br\s*\/?>|<\/(p|div|li|h\d|tr)>/gi, "\n")
                .replace(/<[^>]+>/g, "")
                .replace(/&nbsp;/g, " ").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"')
                .replace(/\n\s*\n\s*\n+/g, "\n\n");
        }
        return {
            content: `HTTP ${res.status}\n\n${clip(text.trim(), 20000)}`,
            isError: !res.ok,
            display: { summary: `${new URL(i.url).host}  ${res.status}` },
        };
    },
});

def({
    name: "view_model",
    description: "Render a Blockbench model (Bedrock .geo.json or .bbmodel) in 3D with its texture and show it to the user in the chat. You also get a 4-view image (front, side, back, 3/4) when the provider supports images. The texture is found automatically from the resource pack (client entity / attachable files, or by name); pass texture to override. Use it after creating or editing a model to check it.",
    input_schema: {
        type: "object",
        properties: {
            path: { type: "string", description: ".geo.json or .bbmodel file" },
            texture: { type: "string", description: "PNG texture (optional)" },
            geometry: { type: "string", description: "Geometry identifier when the file has several" },
            yaw: { type: "number", description: "Rotation in degrees (0 = front). Default 35" },
            pitch: { type: "number", description: "Camera tilt in degrees. Default 22" },
        },
        required: ["path"],
    },
    permission(i, ctx) {
        if (i.texture) {
            const t = readPermission(ctx, resolvePath(ctx, i.texture), "Leer");
            if (t) return t;
        }
        return readPermission(ctx, resolvePath(ctx, i.path), "Leer");
    },
    async run(i, ctx) {
        const { loadModel } = require("./model3d/scene");
        const p = resolvePath(ctx, i.path);
        if (!fs.existsSync(p)) throw new ToolError(`No existe: ${i.path}`);
        let scene;
        try {
            scene = loadModel(p, { texture: i.texture ? resolvePath(ctx, i.texture) : undefined, geometry: i.geometry });
        } catch (e) {
            throw new ToolError(`No pude leer el modelo: ${e.message}`);
        }
        const { bounds, toPNG } = require("./model3d/render");
        const b = bounds(scene);
        const tex = scene.textureFile ? rel(ctx, scene.textureFile) : scene.textures.some(Boolean) ? "embebida" : "sin textura";
        const info = `${scene.id} · ${scene.bones} huesos/grupos · ${scene.cubes} cubos · ${b.size.map((v) => Math.round(v)).join("×")} px · textura: ${tex}`;
        let text = `Modelo mostrado al usuario en el chat.\n${info}`;
        if (scene.textureError) text += `\nNo se pudo leer la textura: ${scene.textureError}`;
        if (!scene.textureFile && !scene.textures.some(Boolean)) text += "\nNo encontré textura: se ve con colores planos por hueso.";
        const display = { summary: `${rel(ctx, p)}  ${scene.cubes} cubos`, model: { scene, yaw: i.yaw, pitch: i.pitch, info } };
        if (!ctx.imagesOk) return { content: text, display };
        const { png: img, views } = toPNG(scene);
        return {
            content: [
                { type: "image", source: { type: "base64", media_type: "image/png", data: img.toString("base64") } },
                { type: "text", text: `${text}\nImagen: 4 vistas (${views.join(", ")}).` },
            ],
            display,
        };
    },
});

def({
    name: "todo_write",
    description: "Replace the task list shown to the user. Use it for multi-step work: one task in_progress at a time; mark tasks completed as soon as they are done.",
    input_schema: {
        type: "object",
        properties: {
            todos: {
                type: "array",
                items: {
                    type: "object",
                    properties: {
                        content: { type: "string" },
                        status: { type: "string", enum: ["pending", "in_progress", "completed"] },
                    },
                    required: ["content", "status"],
                },
            },
        },
        required: ["todos"],
    },
    permission: () => null,
    async run(i, ctx) {
        ctx.session.todos = i.todos.map((t) => ({ content: String(t.content), status: t.status }));
        const done = i.todos.filter((t) => t.status === "completed").length;
        return { content: "Lista de tareas actualizada.", display: { summary: `${done}/${i.todos.length} completadas`, hidden: true } };
    },
});

// ─── Minecraft (solo con /minecraft activo) ──────────────────────────────────
// Las mismas herramientas que `pcake mcp`, sobre el puente de la sesión.

{
    const { TOOLS: MC_TOOLS, createHandlers } = require("../mcp/server");
    const handlersFor = (ctx) => {
        const b = ctx.session.mc;
        if (!b) throw new ToolError("Minecraft no está activo: pide al usuario que escriba /minecraft en pcake ai.");
        return b._handlers || (b._handlers = createHandlers(b));
    };
    const summaries = {
        minecraft_status: (i, t) => t.split("\n")[0],
        minecraft_command: (i) => {
            const list = i.commands && i.commands.length ? i.commands : [i.command || ""];
            return list.length > 1 ? `${list.length} comandos` : `/${String(list[0]).replace(/^\/+/, "")}`;
        },
        minecraft_events: (i, t) => { const n = t.split("\n").filter((l) => l.startsWith("#")).length; return n ? `${n} evento${n === 1 ? "" : "s"}` : "sin eventos nuevos"; },
        minecraft_subscribe: (i) => `${i.unsubscribe ? "−" : "+"} ${i.event}`,
    };
    for (const t of MC_TOOLS) {
        def({
            name: t.name,
            description: t.description,
            input_schema: t.inputSchema,
            when: (session) => !!session.mc,
            permission(i) {
                if (t.name !== "minecraft_command") return null;
                const list = i.commands && i.commands.length ? i.commands : [i.command || ""];
                return {
                    title: list.length > 1 ? `Ejecutar ${list.length} comandos en Minecraft` : "Ejecutar en Minecraft",
                    detail: list.slice(0, 12).map((c) => "/" + String(c).replace(/^\/+/, "")),
                    key: "minecraft", // "siempre" = todos los comandos de esta sesión
                    always: true,
                };
            },
            async run(i, ctx) {
                const r = await handlersFor(ctx)[t.name](i);
                const text = r.content.map((c) => c.text).join("\n");
                const lines = t.name === "minecraft_status" ? undefined : text.split("\n").slice(0, 8);
                return { content: text, isError: !!r.isError, display: { summary: summaries[t.name](i, text), lines } };
            },
        });
    }
}

module.exports = { tools, validate, ToolError, SHELL, globToRegex };
