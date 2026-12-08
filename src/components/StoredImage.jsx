import { useState } from "react";
import { useStoredImage } from "../lib/imageStore.js";
import { isRemoteUrl } from "../lib/schema.js";

/** An image from the paper's IndexedDB store or a remote URL, with loading/missing states. */
export default function StoredImage({ paperId, path, alt = "", className = "q-img" }) {
  const { src, status } = useStoredImage(paperId, path);
  const [failed, setFailed] = useState(false);

  if (status === "loading") return <span className={`${className} img-skeleton`} aria-hidden="true" />;
  if (status === "missing" || !src)
    return (
      <span className="img-missing" role="status">
        Image not found{path ? `: ${String(path).split("/").pop()}` : ""}
      </span>
    );
  if (failed && isRemoteUrl(path))
    return (
      <a className="img-missing" href={path} target="_blank" rel="noreferrer">
        Open source image
      </a>
    );
  return (
    <img
      className={className}
      src={src}
      alt={alt}
      loading="lazy"
      decoding="async"
      onError={() => setFailed(true)}
    />
  );
}
