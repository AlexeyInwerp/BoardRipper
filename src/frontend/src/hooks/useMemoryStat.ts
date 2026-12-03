import { useEffect, useState } from 'react';
import { useT, useLanguage } from '../i18n/react';
import { fmtBytes } from '../i18n';

/**
 * Live memory usage for the status bar.
 *
 * Source chain:
 * 1. `performance.measureUserAgentSpecificMemory()` — precise, includes
 *    dedicated workers (the parse worker!), but requires cross-origin
 *    isolation (COOP/COEP headers — served by the Go backend and the vite
 *    dev server). Polled every 20 s; the browser may take seconds to
 *    resolve a measurement, which is fine for a status readout.
 * 2. `performance.memory.usedJSHeapSize` — Chrome/Edge/Electron only, and
 *    WITHOUT cross-origin isolation the value is bucketized and updated
 *    only every ~20 minutes, so it's marked `≈` and labelled stale in the
 *    tooltip. Better than nothing (Electron file:// has no headers).
 * 3. Neither available (Firefox/Safari, non-isolated) → null, stat hidden.
 */

interface MemoryStat {
  label: string;
  title: string;
}

interface UAMemoryBreakdownEntry {
  bytes: number;
  types: string[];
}
interface UAMemoryResult {
  bytes: number;
  breakdown: UAMemoryBreakdownEntry[];
}
type MeasureFn = () => Promise<UAMemoryResult>;

export function useMemoryStat(): MemoryStat | null {
  const t = useT();
  const lang = useLanguage();
  const [stat, setStat] = useState<MemoryStat | null>(null);

  // Re-run on a language switch: the readout is rebuilt by the timers below,
  // and restarting them is cheaper than threading the language into each.
  useEffect(() => {
    const fmt = (bytes: number) => fmtBytes(bytes, lang);
    // i18n: status-bar readout; "Mem" = memory, ≈ marks an approximate value; keep it short
    const approx = (bytes: number) => t('memory.approx', 'Mem ≈ {size}', { size: fmt(bytes) });
    const perf = performance as unknown as {
      measureUserAgentSpecificMemory?: MeasureFn;
      memory?: { usedJSHeapSize: number; totalJSHeapSize: number };
    };

    let cancelled = false;
    let timer: ReturnType<typeof setInterval> | null = null;

    if (typeof crossOriginIsolated !== 'undefined' && crossOriginIsolated && perf.measureUserAgentSpecificMemory) {
      // The precise API resolves at the next major GC — potentially tens of
      // seconds on an idle page. Seed the stat from performance.memory (≈)
      // immediately so the bar isn't blank, then upgrade in place.
      if (perf.memory) {
        setStat({
          label: approx(perf.memory.usedJSHeapSize),
          title: t('memory.pendingTitle', 'Approximate JS heap — precise measurement pending (resolves at the next GC).'),
        });
      }
      const fallbackToHeapPolling = () => {
        // Precise API permanently unavailable (headless shells reject with
        // SecurityError despite isolation) — poll the approximate heap instead.
        if (timer) clearInterval(timer);
        timer = null;
        if (!perf.memory) return;
        const read = () => setStat({
          label: approx(perf.memory!.usedJSHeapSize),
          title: t('memory.unavailableTitle', 'Approximate JS heap (performance.memory) — precise measurement unavailable in this browser build.'),
        });
        read();
        timer = setInterval(read, 5_000);
      };
      const measure = async () => {
        try {
          const res = await perf.measureUserAgentSpecificMemory!();
          if (cancelled) return;
          let workers = 0;
          for (const e of res.breakdown) {
            if (e.types.some(ty => ty.includes('Worker'))) workers += e.bytes;
          }
          setStat({
            // i18n: status-bar readout; "Mem" = memory, keep it short
            label: t('memory.precise', 'Mem: {size}', { size: fmt(res.bytes) }),
            title: t('memory.preciseTitle', 'JS memory, precise (cross-origin isolated)\nTotal: {total}\nWorkers (incl. parse worker): {workers}\nUpdates every ~20 s', { total: fmt(res.bytes), workers: fmt(workers) }),
          });
        } catch (e) {
          if (!cancelled && e instanceof DOMException && e.name === 'SecurityError') fallbackToHeapPolling();
          // other rejections are transient — keep the last value, retry on interval
        }
      };
      // Interval registered BEFORE the first call: measure() may reject fast
      // (SecurityError) and switch `timer` to heap polling — assigning the
      // measure interval afterwards would clobber the fallback's handle.
      timer = setInterval(measure, 20_000);
      void measure();
    } else if (perf.memory) {
      const read = () => {
        const m = perf.memory!;
        setStat({
          label: approx(m.usedJSHeapSize),
          title: t('memory.bucketizedTitle', 'Approximate JS heap (performance.memory).\nWithout cross-origin isolation the browser bucketizes this value and refreshes it only every ~20 minutes — treat as a rough indicator.'),
        });
      };
      read();
      timer = setInterval(read, 5_000);
    }

    return () => {
      cancelled = true;
      if (timer) clearInterval(timer);
    };
  }, [t, lang]);

  return stat;
}
