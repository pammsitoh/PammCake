/**
 * render.js — rasterizador por software para modelos de Blockbench.
 *
 *   rasterize(scene, { w, h, yaw, pitch }) → grilla de píxeles [r,g,b] | null
 *   toLines(grid)       → líneas de terminal (medios bloques ▀▄, truecolor)
 *   toPNG(scene)        → PNG con 4 vistas (frente, lado, atrás, 3/4) para el modelo de IA
 *
 * Proyección ortográfica, z-buffer, texturas con muestreo "nearest" (pixel art
 * nítido), luz estilo Minecraft, contorno oscuro y sombra con dithering.
 */

const D = require("../../ui/dither");
const T = require("../../ui/term");
const theme = require("../../ui/theme");
const png = require("./png");

const PALETTE = [theme.pink, theme.rose, theme.cream, theme.info, theme.ok, theme.warn, theme.berry].map((h) => T.hex(h));
const OUTLINE = T.hex("#120810");
const SHADOW = T.hex(theme.plum);
const LIGHT = (() => { const v = [0.35, 1, -0.55]; const l = Math.hypot(...v); return v.map((x) => x / l); })();

const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const norm = (v) => { const l = Math.hypot(...v) || 1; return v.map((x) => x / l); };

/** Centro, radio horizontal y alto del modelo (para encuadrar igual en cualquier giro). */
function bounds(scene) {
    if (scene._bounds) return scene._bounds;
    let minY = Infinity, maxY = -Infinity, minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity;
    for (const q of scene.quads) for (const [x, y, z] of q.p) {
        minX = Math.min(minX, x); maxX = Math.max(maxX, x);
        minY = Math.min(minY, y); maxY = Math.max(maxY, y);
        minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z);
    }
    const cx = (minX + maxX) / 2, cz = (minZ + maxZ) / 2;
    let r = 0;
    for (const q of scene.quads) for (const [x, , z] of q.p) r = Math.max(r, Math.hypot(x - cx, z - cz));
    scene._bounds = { cx, cz, minY, maxY, r: r || 1, size: [maxX - minX, maxY - minY, maxZ - minZ] };
    return scene._bounds;
}

/**
 * @param {object} scene  de scene.loadModel
 * @param {{ w:number, h:number, yaw?:number, pitch?:number, shadow?:boolean, outline?:boolean }} o
 *   yaw: grados; 0 = de frente (cara north), positivo = gira el modelo hacia la derecha
 */
function rasterize(scene, { w, h, yaw = 35, pitch = 22, shadow = true, outline = true, zoom = 1 }) {
    const b = bounds(scene);
    const ya = (yaw * Math.PI) / 180, pa = (pitch * Math.PI) / 180;
    const cy = Math.cos(ya), sy = Math.sin(ya), cp = Math.cos(pa), sp = Math.sin(pa);
    const midY = (b.minY + b.maxY) / 2;
    const spanH = (b.maxY - b.minY) * cp + 2 * b.r * sp;
    const scale = Math.min((w - 2) / (2 * b.r), (h - 3) / Math.max(1, spanH)) * zoom;
    const ox = w / 2, oy = h / 2 - (shadow ? 1 : 0);

    // mundo → pantalla. La cámara mira desde -Z (el frente) hacia +Z.
    const project = ([x, y, z]) => {
        x -= b.cx; y -= midY; z -= b.cz;
        const x1 = x * cy - z * sy, z1 = x * sy + z * cy;
        // cámara arriba mirando hacia abajo: lo de atrás sube en pantalla y se ve la cara superior
        const y2 = y * cp + z1 * sp, z2 = z1 * cp - y * sp;
        return [ox - x1 * scale, oy - y2 * scale, z2];
    };

    const color = new Array(w * h).fill(null);
    const depth = new Float32Array(w * h).fill(Infinity);

    for (const q of scene.quads) {
        const n = norm(cross(sub(q.p[3], q.p[0]), sub(q.p[1], q.p[0])));
        const shade = 0.52 + 0.48 * Math.max(0, n[0] * LIGHT[0] + n[1] * LIGHT[1] + n[2] * LIGHT[2]);
        const tex = scene.textures[q.tex] || null;
        const flat = PALETTE[q.group % PALETTE.length];
        const s = q.p.map(project);
        for (const [i0, i1, i2] of [[0, 1, 2], [0, 2, 3]]) {
            const A = s[i0], B = s[i1], C = s[i2];
            const area = (B[0] - A[0]) * (C[1] - A[1]) - (B[1] - A[1]) * (C[0] - A[0]);
            if (Math.abs(area) < 1e-6) continue;
            const x0 = Math.max(0, Math.floor(Math.min(A[0], B[0], C[0]))), x1 = Math.min(w - 1, Math.ceil(Math.max(A[0], B[0], C[0])));
            const y0 = Math.max(0, Math.floor(Math.min(A[1], B[1], C[1]))), y1 = Math.min(h - 1, Math.ceil(Math.max(A[1], B[1], C[1])));
            const uA = q.uv[i0], uB = q.uv[i1], uC = q.uv[i2];
            for (let py = y0; py <= y1; py++) {
                for (let px = x0; px <= x1; px++) {
                    const X = px + 0.5, Y = py + 0.5;
                    const w0 = ((B[0] - X) * (C[1] - Y) - (B[1] - Y) * (C[0] - X)) / area;
                    const w1 = ((C[0] - X) * (A[1] - Y) - (C[1] - Y) * (A[0] - X)) / area;
                    const w2 = 1 - w0 - w1;
                    if (w0 < -1e-4 || w1 < -1e-4 || w2 < -1e-4) continue;
                    const z = w0 * A[2] + w1 * B[2] + w2 * C[2];
                    const idx = py * w + px;
                    if (z >= depth[idx]) continue;
                    let rgb;
                    if (tex) {
                        const u = w0 * uA[0] + w1 * uB[0] + w2 * uC[0];
                        const v = w0 * uA[1] + w1 * uB[1] + w2 * uC[1];
                        const tx = Math.min(tex.width - 1, Math.max(0, Math.floor(u * tex.width)));
                        const ty = Math.min(tex.height - 1, Math.max(0, Math.floor(v * tex.height)));
                        const o = (ty * tex.width + tx) * 4;
                        if (tex.data[o + 3] < 110) continue; // transparente
                        rgb = [tex.data[o], tex.data[o + 1], tex.data[o + 2]];
                    } else rgb = flat;
                    depth[idx] = z;
                    color[idx] = [Math.round(rgb[0] * shade), Math.round(rgb[1] * shade), Math.round(rgb[2] * shade)];
                }
            }
        }
    }

    // contorno: los bordes de la silueta se oscurecen
    if (outline) {
        const edge = [];
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
            const i = y * w + x;
            if (!color[i]) continue;
            const empty = (xx, yy) => xx < 0 || yy < 0 || xx >= w || yy >= h || !color[yy * w + xx];
            if (empty(x - 1, y) || empty(x + 1, y) || empty(x, y - 1) || empty(x, y + 1)) edge.push(i);
        }
        for (const i of edge) color[i] = T.mix(color[i], OUTLINE, 0.45);
    }

    // sombra en el suelo con dithering
    if (shadow) {
        const g = project([b.cx, b.minY, b.cz]);
        const rx = b.r * scale * 0.78, ry = Math.max(1, rx * Math.max(0.25, sp));
        for (let y = Math.floor(g[1] - ry); y <= Math.ceil(g[1] + ry); y++) {
            for (let x = Math.floor(g[0] - rx); x <= Math.ceil(g[0] + rx); x++) {
                if (x < 0 || y < 0 || x >= w || y >= h || color[y * w + x]) continue;
                const d = Math.hypot((x + 0.5 - g[0]) / rx, (y + 0.5 - g[1]) / ry);
                if (d < 1 && D.bayer(x, y) < Math.pow(1 - d, 1.4) * 0.6) color[y * w + x] = SHADOW;
            }
        }
    }

    const grid = [];
    for (let y = 0; y < h; y++) grid.push(color.slice(y * w, (y + 1) * w));
    return grid;
}

const toLines = (grid) => D.renderPixels(grid);

/** PNG de 4 vistas (2×2) para que el modelo de IA vea lo que hizo. */
function toPNG(scene, cell = 160, upscale = 2) {
    const views = [
        { yaw: 0, pitch: 8, label: "frente" },
        { yaw: 90, pitch: 8, label: "lado" },
        { yaw: 180, pitch: 8, label: "atrás" },
        { yaw: 35, pitch: 25, label: "3/4" },
    ];
    const W = cell * 2 * upscale, H = cell * 2 * upscale;
    const out = new Uint8Array(W * H * 4);
    const bg = T.hex("#1A1218"), bg2 = T.hex("#221820");
    views.forEach((v, k) => {
        const grid = rasterize(scene, { w: cell, h: cell, yaw: v.yaw, pitch: v.pitch, shadow: false });
        const ox = (k % 2) * cell, oy = Math.floor(k / 2) * cell;
        for (let y = 0; y < cell; y++) for (let x = 0; x < cell; x++) {
            const checker = ((x >> 3) + (y >> 3)) % 2 ? bg : bg2;
            const c = grid[y][x] || checker;
            for (let dy = 0; dy < upscale; dy++) for (let dx = 0; dx < upscale; dx++) {
                const o = (((oy + y) * upscale + dy) * W + (ox + x) * upscale + dx) * 4;
                out[o] = c[0]; out[o + 1] = c[1]; out[o + 2] = c[2]; out[o + 3] = 255;
            }
        }
    });
    return { png: png.encode(W, H, out), views: views.map((v) => v.label) };
}

module.exports = { rasterize, toLines, toPNG, bounds };
