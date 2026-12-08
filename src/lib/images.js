import { safeFileName } from "./format.js";

export const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

const EXTENSION_BY_TYPE = {
  "image/png": "png",
  "image/jpeg": "jpg",
  "image/webp": "webp",
  "image/gif": "gif",
  "image/avif": "avif",
  "image/bmp": "bmp",
  "image/svg+xml": "svg",
};

export function validateImageFile(file) {
  if (!file || !EXTENSION_BY_TYPE[file.type]) {
    return `"${file?.name || "File"}" is not a supported image (PNG, JPEG, WebP, GIF, AVIF, BMP or SVG).`;
  }
  if (file.size > MAX_IMAGE_BYTES) return `"${file.name}" is larger than 10 MB.`;
  return null;
}

/** Unique, paper-scoped storage path for a user-added image. */
export function newImagePath(paperId, hint, file) {
  const ext = EXTENSION_BY_TYPE[file.type] || "png";
  const unique = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
  return `images/${safeFileName(paperId, "paper")}/manual-${safeFileName(hint, "img")}-${unique}.${ext}`;
}
