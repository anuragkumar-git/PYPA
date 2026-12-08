import { useEffect, useState } from "react";
import { getImageBlob, getPaperImages } from "../db.js";
import { isRemoteUrl, normalizeImagePath } from "./schema.js";

/**
 * Lazy, reference-counted object-URL cache for images kept in IndexedDB.
 * Replaces the old approach of resolving every image of the whole bank into object URLs at
 * start-up. Entries are released shortly after their last user unmounts.
 */
const RELEASE_DELAY_MS = 30_000;
const entries = new Map();
const keyOf = (paperId, path) => `${paperId}::${normalizeImagePath(path)}`;

function ensure(paperId, path) {
  const key = keyOf(paperId, path);
  let entry = entries.get(key);
  if (!entry) {
    entry = { key, url: null, refs: 0, pinned: 0, timer: null, promise: null };
    entries.set(key, entry);
    entry.promise = getImageBlob(path, paperId)
      .then((blob) => {
        if (blob) entry.url = URL.createObjectURL(blob);
        else entries.delete(key); // do not cache misses; the image may be added later
        return entry.url;
      })
      .catch(() => {
        entries.delete(key);
        return null;
      });
  }
  return entry;
}

function scheduleRelease(entry) {
  if (entry.refs > 0 || entry.pinned > 0 || entry.timer) return;
  entry.timer = window.setTimeout(() => {
    entry.timer = null;
    if (entry.refs === 0 && entry.pinned === 0) {
      if (entry.url) URL.revokeObjectURL(entry.url);
      entries.delete(entry.key);
    }
  }, RELEASE_DELAY_MS);
}

function retain(paperId, path) {
  const entry = ensure(paperId, path);
  entry.refs++;
  if (entry.timer) {
    window.clearTimeout(entry.timer);
    entry.timer = null;
  }
  return entry;
}

function release(paperId, path) {
  const entry = entries.get(keyOf(paperId, path));
  if (!entry) return;
  entry.refs = Math.max(0, entry.refs - 1);
  scheduleRelease(entry);
}

export function peekImage(paperId, path) {
  if (isRemoteUrl(path)) return String(path).trim();
  return entries.get(keyOf(paperId, path))?.url || null;
}

/** Load every image of a paper up front (used by the exam so navigation never flashes). */
export async function pinPaperImages(paperId) {
  const stored = await getPaperImages(paperId);
  const pinned = [];
  for (const image of stored) {
    const key = keyOf(paperId, image.path);
    let entry = entries.get(key);
    if (!entry) {
      const url = image.blob ? URL.createObjectURL(image.blob) : null;
      if (!url) continue;
      entry = { key, url, refs: 0, pinned: 0, timer: null, promise: Promise.resolve(url) };
      entries.set(key, entry);
    } else {
      await entry.promise;
    }
    entry.pinned++;
    if (entry.timer) {
      window.clearTimeout(entry.timer);
      entry.timer = null;
    }
    pinned.push(entry);
  }
  return () =>
    pinned.forEach((entry) => {
      entry.pinned = Math.max(0, entry.pinned - 1);
      scheduleRelease(entry);
    });
}

/** Call after deleting or replacing stored images so stale object URLs are not reused. */
export function invalidateImages(paperId) {
  for (const [key, entry] of [...entries]) {
    if (!key.startsWith(`${paperId}::`)) continue;
    if (entry.timer) window.clearTimeout(entry.timer);
    if (entry.url) URL.revokeObjectURL(entry.url);
    entries.delete(key);
  }
}

/** { src, status: "ready" | "loading" | "missing" } for a stored or remote image path. */
export function useStoredImage(paperId, path) {
  const remote = isRemoteUrl(path);
  const key = `${paperId}::${path}`;
  // Result of the last async lookup, tagged with the key it belongs to.
  const [loaded, setLoaded] = useState({ key: null, url: null });

  useEffect(() => {
    if (!path || remote) return undefined;
    let cancelled = false;
    const entry = retain(paperId, path);
    entry.promise.then((url) => {
      if (!cancelled) setLoaded({ key, url });
    });
    return () => {
      cancelled = true;
      release(paperId, path);
    };
  }, [paperId, path, remote, key]);

  if (!path) return { src: null, status: "missing" };
  if (remote) return { src: String(path).trim(), status: "ready" };
  if (loaded.key === key) return loaded.url ? { src: loaded.url, status: "ready" } : { src: null, status: "missing" };
  const cached = peekImage(paperId, path);
  return cached ? { src: cached, status: "ready" } : { src: null, status: "loading" };
}
