export const DB_NAME = "rrb-je-tracker"; // unchanged so existing browser data keeps loading
export const DB_VERSION = 5;

export const LABELS = ["A", "B", "C", "D"];
export const OPTION_COUNT = 4;

export const MAX_IMPORT_BYTES = 100 * 1024 * 1024;
export const MAX_QUESTIONS = 20000;

export const IMAGE_EXTENSIONS = /\.(png|jpe?g|webp|gif|svg|avif|bmp)(?:[?#].*)?$/i;
export const IMAGE_ACCEPT =
  "image/png,image/jpeg,image/webp,image/gif,image/avif,image/bmp,image/svg+xml";

export const ACTIVE_EXAM_KEY = "pypa-active-exam-v1";
// Practice sessions were removed; their localStorage store is migrated once, then deleted.
export const LEGACY_PROGRESS_KEY = "rrb-je-pyq-progress-v1";

export const BUNDLE_FORMAT = "pypa-bundle";
export const BUNDLE_VERSION = 5;

export const IMAGE_MIME = {
  svg: "image/svg+xml",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
  avif: "image/avif",
  bmp: "image/bmp",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
};
