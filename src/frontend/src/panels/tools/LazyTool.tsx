/**
 * A tool whose code is fetched when it is first opened (the VRAM decoder
 * brings a ~100 KB catalog with it).
 *
 * Not `React.lazy`: that keeps a failed load for good — one dropped request
 * on a NAS, or a chunk pruned by an update, and the rejection is re-thrown on
 * every later render, the panel's error boundary takes over the whole Tools
 * panel, and "Reload panel" re-renders the same cached failure. Here a failed
 * load is a message inside the tool's own area, the way back stays, and the
 * load can be tried again.
 */
import { useEffect, useState, type ComponentType } from 'react';
import { useT } from '../../i18n/react';
import { log } from '../../store/log-store';

type Loaded = { default: ComponentType };
type Loader = () => Promise<Loaded>;

/** Loaded tools, so opening one a second time shows it at once. */
const loaded = new Map<Loader, ComponentType>();

/** Failed loads: the address the browser named, and how often it failed. */
const failures = new Map<Loader, { url: string | null; count: number }>();

/** The address in a browser's "failed to fetch dynamically imported module: <url>" error, when it gives one. */
function failedModuleUrl(err: unknown): string | null {
  const m = /(?:https?|file):\/\/[^\s'")]+/.exec(err instanceof Error ? err.message : String(err));
  return m ? m[0] : null;
}

/**
 * The address a loader imports, read from the loader's own source —
 * `() => import("./VramDecoderTool-abc123.js")` after a build, an absolute
 * `/src/…` path on the dev server. Safari's load error names no address
 * ("Importing a module script failed."), so this is the only way to know it
 * there. `base` is the module the loader is written in.
 */
function loaderUrl(load: Loader, base: string): string | null {
  const m = /import\(\s*(["'`])([^"'`]+)\1/.exec(Function.prototype.toString.call(load));
  if (!m) return null;
  try { return new URL(m[2], base).href; } catch { return null; }
}

/**
 * Chromium and WebKit both remember a module address that failed to load for
 * as long as the page lives: importing it again answers with the old failure
 * and asks the server nothing. So a second try asks for the same file under
 * an address the browser has not seen (`?retry=n`). The file is the same and
 * so is everything it imports — only this one module is fetched anew.
 * Returns null when no address is known: then only a page reload can help.
 */
function importAgain(load: Loader, base: string): Promise<Loaded> | null {
  const failure = failures.get(load);
  if (!failure) return load();
  const known = failure.url ?? loaderUrl(load, base);
  if (!known) return null;
  const url = new URL(known);
  url.searchParams.set('retry', String(failure.count));
  return import(/* @vite-ignore */ url.href) as Promise<Loaded>;
}

/**
 * @param load  the tool's `() => import('./SomeTool')`, a stable (module-level) function
 * @param base  `import.meta.url` of the module that function is written in
 */
export function LazyTool({ load, base }: { load: Loader; base: string }) {
  const t = useT();
  const [Tool, setTool] = useState<ComponentType | null>(() => loaded.get(load) ?? null);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (loaded.has(load)) return;
    let live = true;
    const attemptLoad = importAgain(load, base);
    if (!attemptLoad) {
      // No address to ask for again: start the page over, which fetches everything.
      window.location.reload();
      return;
    }
    attemptLoad.then(
      mod => {
        loaded.set(load, mod.default);
        failures.delete(load);
        // A component is a function: hand it to setState wrapped, or React calls it.
        if (live) setTool(() => mod.default);
      },
      err => {
        const before = failures.get(load);
        failures.set(load, { url: failedModuleUrl(err) ?? before?.url ?? null, count: (before?.count ?? 0) + 1 });
        log.ui.warn('Tools: a tool failed to load:', err);
        if (live) setFailed(true);
      },
    );
    return () => { live = false; };
  }, [load, base, attempt]);

  if (Tool) return <Tool />;
  if (failed) {
    return (
      <div className="tools-load-failed" data-testid="tools-load-failed">
        <p>{t('tools.loadFailed', 'This tool could not be loaded. Check the connection to the server and try again. If it keeps failing, reload the page.')}</p>
        <button type="button" className="tools-load-retry" data-testid="tools-load-retry" onClick={() => { setFailed(false); setAttempt(n => n + 1); }}>
          {/* i18n: button under "This tool could not be loaded": load it again */ t('tools.loadRetry', 'Try again')}
        </button>
      </div>
    );
  }
  return <div className="tools-loading">{t('tools.loading', 'Loading…')}</div>;
}
