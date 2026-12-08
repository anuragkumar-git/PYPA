import { useCallback, useEffect, useState } from "react";

/**
 * Minimal hash router (no dependency, and no server rewrites needed on static hosting):
 *   #/papers   #/papers/<id>?tab=questions   #/questions   #/topics   #/analytics   #/backup
 */
function parse(hash) {
  const raw = String(hash || "").replace(/^#/, "") || "/papers";
  const [path, query = ""] = raw.split("?");
  const parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  return { name: parts[0] || "papers", id: parts[1] || null, query: new URLSearchParams(query) };
}

export function useRoute() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parse(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  return route;
}

export function hrefTo(name, id, query) {
  const base = `#/${name}${id ? `/${encodeURIComponent(id)}` : ""}`;
  const q = query ? new URLSearchParams(query).toString() : "";
  return q ? `${base}?${q}` : base;
}

export function useNavigate() {
  return useCallback((name, id, query) => {
    window.location.hash = hrefTo(name, id, query);
  }, []);
}

export function replaceQuery(query) {
  const { name, id } = parse(window.location.hash);
  window.history.replaceState(null, "", hrefTo(name, id, query));
}
