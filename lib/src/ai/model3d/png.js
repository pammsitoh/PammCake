/**
 * png.js — PNG mínimo sin dependencias (solo zlib de Node).
 *   decode(buf)  → { width, height, data: Uint8Array RGBA }
 *   encode(w, h, rgba) → Buffer
 * Soporta 8 bits: gris, gris+alfa, RGB, RGBA y paleta (con tRNS). Sin entrelazado.
 */

const zlib = require("zlib");

const SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function decode(buf) {
    if (!buf.subarray(0, 8).equals(SIG)) throw new Error("no es un PNG");
    let pos = 8, width, height, depth, type, interlace, palette, trns;
    const idat = [];
    while (pos < buf.length) {
        const len = buf.readUInt32BE(pos);
        const kind = buf.toString("ascii", pos + 4, pos + 8);
        const body = buf.subarray(pos + 8, pos + 8 + len);
        if (kind === "IHDR") {
            width = body.readUInt32BE(0); height = body.readUInt32BE(4);
            depth = body[8]; type = body[9]; interlace = body[12];
        } else if (kind === "PLTE") palette = body;
        else if (kind === "tRNS") trns = body;
        else if (kind === "IDAT") idat.push(body);
        else if (kind === "IEND") break;
        pos += 12 + len;
    }
    if (depth !== 8) throw new Error(`PNG de ${depth} bits no soportado`);
    if (interlace) throw new Error("PNG entrelazado no soportado");
    const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
    if (!channels) throw new Error(`tipo de PNG ${type} no soportado`);

    const raw = zlib.inflateSync(Buffer.concat(idat));
    const stride = width * channels;
    const px = Buffer.alloc(stride * height);
    let prev = Buffer.alloc(stride);
    for (let y = 0; y < height; y++) {
        const f = raw[y * (stride + 1)];
        const line = raw.subarray(y * (stride + 1) + 1, (y + 1) * (stride + 1));
        const out = px.subarray(y * stride, (y + 1) * stride);
        for (let i = 0; i < stride; i++) {
            const a = i >= channels ? out[i - channels] : 0;
            const b = prev[i];
            const c = i >= channels ? prev[i - channels] : 0;
            let v = line[i];
            if (f === 1) v += a;
            else if (f === 2) v += b;
            else if (f === 3) v += (a + b) >> 1;
            else if (f === 4) {
                const p = a + b - c, pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
                v += pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
            }
            out[i] = v & 255;
        }
        prev = out;
    }

    const data = new Uint8Array(width * height * 4);
    for (let i = 0; i < width * height; i++) {
        const o = i * 4;
        if (type === 6) { data[o] = px[i * 4]; data[o + 1] = px[i * 4 + 1]; data[o + 2] = px[i * 4 + 2]; data[o + 3] = px[i * 4 + 3]; }
        else if (type === 2) { data[o] = px[i * 3]; data[o + 1] = px[i * 3 + 1]; data[o + 2] = px[i * 3 + 2]; data[o + 3] = 255; }
        else if (type === 0) { data[o] = data[o + 1] = data[o + 2] = px[i]; data[o + 3] = 255; }
        else if (type === 4) { data[o] = data[o + 1] = data[o + 2] = px[i * 2]; data[o + 3] = px[i * 2 + 1]; }
        else {
            const k = px[i];
            data[o] = palette[k * 3]; data[o + 1] = palette[k * 3 + 1]; data[o + 2] = palette[k * 3 + 2];
            data[o + 3] = trns && k < trns.length ? trns[k] : 255;
        }
    }
    return { width, height, data };
}

const CRC = (() => {
    const t = new Int32Array(256);
    for (let n = 0; n < 256; n++) {
        let c = n;
        for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
        t[n] = c;
    }
    return t;
})();

function crc32(buf) {
    let c = -1;
    for (let i = 0; i < buf.length; i++) c = CRC[(c ^ buf[i]) & 255] ^ (c >>> 8);
    return (c ^ -1) >>> 0;
}

function chunk(kind, body) {
    const len = Buffer.alloc(4); len.writeUInt32BE(body.length);
    const kb = Buffer.concat([Buffer.from(kind, "ascii"), body]);
    const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(kb));
    return Buffer.concat([len, kb, crc]);
}

function encode(width, height, rgba) {
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(width, 0); ihdr.writeUInt32BE(height, 4);
    ihdr[8] = 8; ihdr[9] = 6; // RGBA
    const raw = Buffer.alloc((width * 4 + 1) * height);
    for (let y = 0; y < height; y++) {
        raw[y * (width * 4 + 1)] = 0;
        Buffer.from(rgba.buffer, rgba.byteOffset + y * width * 4, width * 4).copy(raw, y * (width * 4 + 1) + 1);
    }
    return Buffer.concat([SIG, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

module.exports = { decode, encode };
