/**
 * scene.js — carga modelos de Blockbench a una lista de caras texturizadas.
 *
 * Formatos:
 *   - Bedrock .geo.json (minecraft:geometry, format 1.8 a 1.21): UV de caja o por cara
 *   - Blockbench .bbmodel: elementos, grupos (con rotación) y texturas embebidas
 *
 * Coordenadas como Blockbench: X a la derecha (este), Y arriba, Z hacia el sur.
 * Las caras salen como quads: 4 vértices (sup-izq, sup-der, inf-der, inf-izq
 * vistos desde afuera) y sus 4 coordenadas UV normalizadas.
 */

const fs = require("fs");
const path = require("path");
const png = require("./png");

// ─── matrices 4x4 (fila mayor) ───────────────────────────────────────────────

const I = () => [1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1];
function mul(a, b) {
    const o = new Array(16).fill(0);
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) for (let k = 0; k < 4; k++) o[r * 4 + c] += a[r * 4 + k] * b[k * 4 + c];
    return o;
}
const tr = (x, y, z) => [1, 0, 0, x, 0, 1, 0, y, 0, 0, 1, z, 0, 0, 0, 1];
function rx(d) { const a = d * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [1, 0, 0, 0, 0, c, -s, 0, 0, s, c, 0, 0, 0, 0, 1]; }
function ry(d) { const a = d * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [c, 0, s, 0, 0, 1, 0, 0, -s, 0, c, 0, 0, 0, 0, 1]; }
function rz(d) { const a = d * Math.PI / 180, c = Math.cos(a), s = Math.sin(a); return [c, -s, 0, 0, s, c, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]; }
const apply = (m, [x, y, z]) => [m[0] * x + m[1] * y + m[2] * z + m[3], m[4] * x + m[5] * y + m[6] * z + m[7], m[8] * x + m[9] * y + m[10] * z + m[11]];

/** Rotación alrededor de un pivote, orden de Blockbench (ZYX: primero X). */
function rotAround(pivot, rot) {
    if (!rot || (!rot[0] && !rot[1] && !rot[2])) return I();
    const r = mul(rz(rot[2] || 0), mul(ry(rot[1] || 0), rx(rot[0] || 0)));
    return mul(tr(pivot[0], pivot[1], pivot[2]), mul(r, tr(-pivot[0], -pivot[1], -pivot[2])));
}

// ─── cubos ───────────────────────────────────────────────────────────────────

/** Esquinas de cada cara vistas desde afuera: TL, TR, BR, BL. */
function faceCorners(f, t) {
    const [x0, y0, z0] = f, [x1, y1, z1] = t;
    return {
        north: [[x1, y1, z0], [x0, y1, z0], [x0, y0, z0], [x1, y0, z0]],
        south: [[x0, y1, z1], [x1, y1, z1], [x1, y0, z1], [x0, y0, z1]],
        east: [[x1, y1, z1], [x1, y1, z0], [x1, y0, z0], [x1, y0, z1]],
        west: [[x0, y1, z0], [x0, y1, z1], [x0, y0, z1], [x0, y0, z0]],
        up: [[x0, y1, z0], [x1, y1, z0], [x1, y1, z1], [x0, y1, z1]],
        down: [[x0, y0, z1], [x1, y0, z1], [x1, y0, z0], [x0, y0, z0]],
    };
}

/** UV de caja de Minecraft → rectángulo [x1,y1,x2,y2] por cara (como Blockbench). */
function boxUV([u, v], [w, h, d], mirror) {
    const f = {
        north: [u + d, v + d, u + d + w, v + d + h],
        east: [u, v + d, u + d, v + d + h],
        south: [u + d * 2 + w, v + d, u + d * 2 + w * 2, v + d + h],
        west: [u + d + w, v + d, u + d * 2 + w, v + d + h],
        up: [u + d + w, v + d, u + d, v],
        down: [u + d + w * 2, v, u + d + w, v + d],
    };
    if (mirror) {
        for (const k of Object.keys(f)) f[k] = [f[k][2], f[k][1], f[k][0], f[k][3]];
        [f.east, f.west] = [f.west, f.east];
    }
    return f;
}

/** Rectángulo → 4 esquinas UV (con rotación de cara 0/90/180/270). */
function rectCorners([a, b, c, d], rotation = 0) {
    let pts = [[a, b], [c, b], [c, d], [a, d]];
    for (let r = 0; r < ((rotation / 90) | 0) % 4; r++) pts = [pts[3], pts[0], pts[1], pts[2]];
    return pts;
}

// ─── Bedrock .geo.json ───────────────────────────────────────────────────────

function loadBedrock(json, which) {
    let geos = json["minecraft:geometry"];
    if (!geos) {
        // formato 1.8: { "geometry.nombre": { bones } }
        geos = Object.entries(json).filter(([k]) => k.startsWith("geometry.")).map(([k, g]) => ({
            description: { identifier: k.split(":")[0], texture_width: g.texturewidth, texture_height: g.textureheight }, bones: g.bones,
        }));
    }
    if (!geos || !geos.length) throw new Error("no hay geometrías en el archivo");
    const geo = (which && geos.find((g) => g.description.identifier === which)) || geos[0];
    const tw = geo.description.texture_width || 64, th = geo.description.texture_height || 64;
    const bones = geo.bones || [];
    const byName = new Map(bones.map((b) => [b.name, b]));
    const mx = ([x, y, z]) => [-x, y, z]; // Bedrock → Blockbench (X espejada)
    const brot = (r) => (r ? [-r[0], -r[1], r[2]] : null);

    const worldCache = new Map();
    const world = (b) => {
        if (!b) return I();
        if (worldCache.has(b.name)) return worldCache.get(b.name);
        const parent = b.parent ? world(byName.get(b.parent)) : I();
        const m = mul(parent, rotAround(mx(b.pivot || [0, 0, 0]), brot(b.rotation)));
        worldCache.set(b.name, m);
        return m;
    };

    const quads = [];
    bones.forEach((b, bi) => {
        const W = world(b);
        for (const c of b.cubes || []) {
            const inf = c.inflate || 0;
            const o = c.origin, s = c.size;
            const from = [-(o[0] + s[0]) - inf, o[1] - inf, o[2] - inf];
            const to = [-o[0] + inf, o[1] + s[1] + inf, o[2] + s[2] + inf];
            const M = mul(W, rotAround(mx(c.pivot || [0, 0, 0]), brot(c.rotation)));
            const corners = faceCorners(from, to);
            let rects;
            if (Array.isArray(c.uv)) rects = boxUV(c.uv, s.map(Math.floor), c.mirror !== undefined ? c.mirror : b.mirror);
            else if (c.uv) {
                rects = {};
                for (const [face, fd] of Object.entries(c.uv)) {
                    if (!fd || !fd.uv) continue;
                    const sz = fd.uv_size || [0, 0];
                    rects[face] = [fd.uv[0], fd.uv[1], fd.uv[0] + sz[0], fd.uv[1] + sz[1]];
                }
            } else rects = boxUV([0, 0], s, false);
            for (const face of Object.keys(corners)) {
                const r = rects[face];
                if (!r || (r[0] === r[2] && r[1] === r[3])) continue;
                const uvs = rectCorners(r, c.uv && c.uv[face] && c.uv[face].uv_rotation).map(([u, v]) => [u / tw, v / th]);
                quads.push({ p: corners[face].map((p) => apply(M, p)), uv: uvs, face, tex: 0, group: bi });
            }
        }
    });
    return { quads, textures: [], id: geo.description.identifier, bones: bones.length, cubes: bones.reduce((n, b) => n + (b.cubes || []).length, 0) };
}

// ─── Blockbench .bbmodel ─────────────────────────────────────────────────────

function loadBBModel(json) {
    const res = json.resolution || { width: 16, height: 16 };
    const textures = (json.textures || []).map((t) => {
        try {
            const b64 = String(t.source || "").split(",")[1];
            const img = b64 ? png.decode(Buffer.from(b64, "base64")) : null;
            return img ? { img, uvW: t.uv_width || res.width, uvH: t.uv_height || res.height } : null;
        } catch { return null; }
    });
    const elements = new Map((json.elements || []).map((e) => [e.uuid, e]));
    const quads = [];
    let groupIndex = 0;

    const addElement = (e, parentM, gi) => {
        if (e.visibility === false || !e.from) return;
        const inf = e.inflate || 0;
        const from = e.from.map((v) => v - inf), to = e.to.map((v) => v + inf);
        const M = mul(parentM, rotAround(e.origin || [0, 0, 0], e.rotation));
        const corners = faceCorners(from, to);
        for (const [face, fd] of Object.entries(e.faces || {})) {
            if (!fd || !fd.uv || fd.texture === null || !corners[face]) continue;
            const t = textures[fd.texture] || null;
            const uw = t ? t.uvW : res.width, uh = t ? t.uvH : res.height;
            const uvs = rectCorners(fd.uv, fd.rotation).map(([u, v]) => [u / uw, v / uh]);
            quads.push({ p: corners[face].map((p) => apply(M, p)), uv: uvs, face, tex: fd.texture, group: gi });
        }
    };
    // Blockbench 5: los datos del grupo viven en json.groups y el outliner solo trae uuid + hijos
    const groups = new Map((json.groups || []).map((g) => [g.uuid, g]));
    const walk = (nodes, parentM) => {
        for (const n of nodes || []) {
            if (typeof n === "string") {
                const e = elements.get(n);
                if (e) addElement(e, parentM, groupIndex);
                else if (groups.has(n)) walk([{ uuid: n, children: groups.get(n).children }], parentM);
                continue;
            }
            const g = { ...(groups.get(n.uuid) || {}), ...n };
            if (g.visibility === false) continue;
            groupIndex++;
            walk(g.children, mul(parentM, rotAround(g.origin || [0, 0, 0], g.rotation)));
        }
    };
    if (json.outliner && json.outliner.length) walk(json.outliner, I());
    else for (const e of elements.values()) addElement(e, I(), 0);
    return {
        quads,
        textures: textures.map((t) => t && t.img),
        id: (json.model_identifier || json.name || "modelo"),
        bones: groupIndex,
        cubes: elements.size,
    };
}

// ─── texturas de un proyecto ─────────────────────────────────────────────────

/** Busca la textura de una geometría en el resource pack (entity/, attachables/ o por nombre). */
function findTexture(geoFile, identifier) {
    let dir = path.dirname(path.resolve(geoFile));
    let rp = null;
    for (let i = 0; i < 6 && dir !== path.dirname(dir); i++) {
        if (path.basename(dir) === "models") { rp = path.dirname(dir); break; }
        dir = path.dirname(dir);
    }
    if (!rp) return null;
    const exists = (p) => {
        for (const ext of [".png", ".tga"]) if (fs.existsSync(path.join(rp, p + ext))) return path.join(rp, p + ext);
        return null;
    };
    // 1) archivos de cliente que usan esta geometría
    for (const sub of ["entity", "attachables"]) {
        const d = path.join(rp, sub);
        if (!fs.existsSync(d)) continue;
        const stack = [d];
        while (stack.length) {
            const cur = stack.pop();
            for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
                const full = path.join(cur, e.name);
                if (e.isDirectory()) { stack.push(full); continue; }
                if (!e.name.endsWith(".json")) continue;
                let text;
                try { text = fs.readFileSync(full, "utf8"); } catch { continue; }
                if (!text.includes(identifier)) continue;
                try {
                    const j = JSON.parse(text.replace(/^﻿/, ""));
                    const d2 = (j["minecraft:client_entity"] || j["minecraft:attachable"] || {}).description || {};
                    const geoKey = Object.entries(d2.geometry || {}).find(([, v]) => v === identifier);
                    const texs = d2.textures || {};
                    const t = (geoKey && texs[geoKey[0]]) || texs.default || Object.values(texs)[0];
                    const hit = t && exists(t);
                    if (hit) return hit;
                } catch { /* json con comentarios u otro formato */ }
            }
        }
    }
    // 2) por nombre: geometry.ns.popuco → textures/**/popuco.png
    const name = identifier.split(".").pop();
    const stack = [path.join(rp, "textures")];
    while (stack.length) {
        const cur = stack.pop();
        if (!fs.existsSync(cur)) continue;
        for (const e of fs.readdirSync(cur, { withFileTypes: true })) {
            const full = path.join(cur, e.name);
            if (e.isDirectory()) stack.push(full);
            else if (e.name.toLowerCase() === `${name}.png`) return full;
        }
    }
    return null;
}

/**
 * @param {string} file  .geo.json o .bbmodel
 * @param {{ texture?: string, geometry?: string }} opts
 */
function loadModel(file, opts = {}) {
    const text = fs.readFileSync(file, "utf8").replace(/^﻿/, "");
    const json = JSON.parse(text);
    let scene;
    if (file.endsWith(".bbmodel") || json.meta && json.elements) scene = loadBBModel(json);
    else {
        scene = loadBedrock(json, opts.geometry);
        const texFile = opts.texture || findTexture(file, scene.id);
        scene.textureFile = texFile || null;
        if (texFile && texFile.endsWith(".png")) {
            try { scene.textures = [png.decode(fs.readFileSync(texFile))]; } catch (e) { scene.textureError = e.message; }
        }
    }
    if (!scene.quads.length) throw new Error("el modelo no tiene cubos visibles");
    return scene;
}

module.exports = { loadModel, findTexture, mul, apply, rx, ry, I };
