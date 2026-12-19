/**
 * A way to put a query into the toolbar's global search from outside it —
 * a link that names no single board (`/?q=A2338`) ends there, with the
 * matches listed. The field lives in component state, so this is one
 * pending value plus a listener; nothing else is stored.
 */
type Listener = (query: string) => void;

let pending: string | null = null;
let listener: Listener | null = null;

/** Fill the global search with `query` and open its results. Held until the
 *  search field exists when it does not yet. */
export function requestGlobalSearch(query: string): void {
  const q = query.trim();
  if (!q) return;
  if (listener) listener(q);
  else pending = q;
}

/** The search field registers here; it receives a request made before it
 *  mounted at once. Returns the unsubscribe. */
export function onGlobalSearchRequest(fn: Listener): () => void {
  listener = fn;
  if (pending !== null) {
    const q = pending;
    pending = null;
    fn(q);
  }
  return () => { if (listener === fn) listener = null; };
}
