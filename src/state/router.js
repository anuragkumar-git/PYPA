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

/**
 * Navigation guards stop the browser's Back/Forward from silently throwing away unsaved work.
 * A guard returns null (fine to leave) or a Promise<boolean> (true = the user agreed to leave).
 * Navigation the app starts itself (useNavigate) is intentional and is never blocked.
 */
const guards = new Set();
let allowNext = false;

export function registerNavigationGuard(guard) {
  guards.add(guard);
  return () => guards.delete(guard);
}

export function useRoute() {
  const [route, setRoute] = useState(() => parse(window.location.hash));
  useEffect(() => {
    let settledUrl = window.location.href;
    const onChange = () => {
      const target = window.location.href;
      if (allowNext) {
        allowNext = false;
      } else if (target !== settledUrl) {
        const pending = [...guards].map((guard) => guard()).find(Boolean);
        if (pending) {
          // Put the address back so the page does not change while the user decides.
          window.history.pushState(null, "", settledUrl);
          pending.then((leave) => {
            if (!leave) return;
            allowNext = true;
            window.location.href = target;
          });
          return;
        }
      }
      settledUrl = window.location.href;
      setRoute(parse(window.location.hash));
    };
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
    const next = hrefTo(name, id, query);
    if (next !== window.location.hash) {
      allowNext = true; // the app chose to go there
      window.setTimeout(() => {
        allowNext = false;
      }, 300);
    }
    window.location.hash = next;
  }, []);
}

export function replaceQuery(query) {
  const { name, id } = parse(window.location.hash);
  window.history.replaceState(null, "", hrefTo(name, id, query));
}
