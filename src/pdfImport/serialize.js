/**
 * Images come out of extractPaper() as Blobs ({ blob, width, height, scale }), which IndexedDB can store directly
 * (no base64 bloat). Use these helpers only if you need plain JSON (export / backup / sending somewhere).
 * They walk the whole paper, so questions, options, snapshots and passage images are all covered.
 */
export const blobToDataURL = (blob) =>
  new Promise((res, rej) => { const f = new FileReader(); f.onload = () => res(f.result); f.onerror = rej; f.readAsDataURL(blob); });

export const dataURLToBlob = async (url) => (await fetch(url)).blob();

const isImg = (v) => v && typeof v === 'object' && v.blob instanceof Blob;
const isEncoded = (v) => v && typeof v === 'object' && typeof v.dataUrl === 'string' && 'width' in v;

async function walk(v, fn) {
  if (Array.isArray(v)) return Promise.all(v.map((x) => walk(x, fn)));
  if (v && typeof v === 'object' && !(v instanceof Blob)) {
    const hit = await fn(v);
    if (hit) return hit;
    const out = {};
    for (const [k, x] of Object.entries(v)) out[k] = await walk(x, fn);
    return out;
  }
  return v;
}

/** paper (with Blobs) → JSON-safe object (images as data URLs) */
export const paperToJSON = (paper) =>
  walk(paper, async (v) => (isImg(v) ? { dataUrl: await blobToDataURL(v.blob), width: v.width, height: v.height, scale: v.scale } : null));

/** inverse of paperToJSON */
export const paperFromJSON = (json) =>
  walk(json, async (v) => (isEncoded(v) ? { blob: await dataURLToBlob(v.dataUrl), width: v.width, height: v.height, scale: v.scale } : null));
