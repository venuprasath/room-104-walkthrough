// Decodes an 8-bit PNG to exact RGBA bytes (no colour management, no alpha premultiplication),
// first row = bottom of the picture (GL order). Used for the RGBM light map and environment.
async function decode(buf) {
  const u8 = new Uint8Array(buf), dv = new DataView(buf);
  let p = 8, w = 0, h = 0, depth = 0, ctype = 0;
  const idat = [];
  while (p < u8.length) {
    const len = dv.getUint32(p), type = String.fromCharCode(u8[p + 4], u8[p + 5], u8[p + 6], u8[p + 7]);
    if (type === 'IHDR') { w = dv.getUint32(p + 8); h = dv.getUint32(p + 12); depth = u8[p + 16]; ctype = u8[p + 17]; }
    else if (type === 'IDAT') idat.push(u8.subarray(p + 8, p + 8 + len));
    else if (type === 'IEND') break;
    p += 12 + len;
  }
  if (depth !== 8) throw new Error('only 8-bit PNG');
  const bpp = { 0: 1, 2: 3, 4: 2, 6: 4 }[ctype];
  const raw = new Uint8Array(await new Response(new Blob(idat).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer());
  const stride = w * bpp, out = new Uint8Array(w * h * 4);
  let prev = new Uint8Array(stride), cur = new Uint8Array(stride);
  for (let y = 0; y < h; y++) {
    const o = y * (stride + 1), f = raw[o];
    const row = raw.subarray(o + 1, o + 1 + stride);
    if (f === 0) cur.set(row);
    else if (f === 1) { for (let i = 0; i < stride; i++) cur[i] = row[i] + (i >= bpp ? cur[i - bpp] : 0); }
    else if (f === 2) { for (let i = 0; i < stride; i++) cur[i] = row[i] + prev[i]; }
    else if (f === 3) { for (let i = 0; i < stride; i++) cur[i] = row[i] + (((i >= bpp ? cur[i - bpp] : 0) + prev[i]) >> 1); }
    else if (f === 4) {
      for (let i = 0; i < stride; i++) {
        const a = i >= bpp ? cur[i - bpp] : 0, b = prev[i], c = i >= bpp ? prev[i - bpp] : 0;
        const pp = a + b - c, pa = Math.abs(pp - a), pb = Math.abs(pp - b), pc = Math.abs(pp - c);
        cur[i] = row[i] + (pa <= pb && pa <= pc ? a : pb <= pc ? b : c);
      }
    } else throw new Error('bad PNG filter ' + f);
    const d = (h - 1 - y) * w * 4;
    if (bpp === 4) out.set(cur, d);
    else for (let x = 0; x < w; x++) {
      const s = x * bpp, t = d + x * 4;
      if (bpp === 3) { out[t] = cur[s]; out[t + 1] = cur[s + 1]; out[t + 2] = cur[s + 2]; out[t + 3] = 255; }
      else { out[t] = out[t + 1] = out[t + 2] = cur[s]; out[t + 3] = bpp === 2 ? cur[s + 1] : 255; }
    }
    const tmp = prev; prev = cur; cur = tmp;
  }
  return { width: w, height: h, data: out };
}
self.onmessage = async (e) => {
  try {
    const r = await fetch(e.data.url);
    if (!r.ok) throw new Error(r.status + ' ' + e.data.url);
    const img = await decode(await r.arrayBuffer());
    self.postMessage({ id: e.data.id, ...img }, [img.data.buffer]);
  } catch (err) {
    self.postMessage({ id: e.data.id, error: String(err) });
  }
};
