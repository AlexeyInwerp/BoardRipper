import { useMemo, useSyncExternalStore } from 'react';
import { getLanguage, subscribeLanguage, t, type UiLang } from './index';

/** The current interface language; the component re-renders when it changes. */
export function useLanguage(): UiLang {
  return useSyncExternalStore(subscribeLanguage, getLanguage, () => 'en' as UiLang);
}

/**
 * `const t = useT();` at the top of every component that shows translated
 * text: the subscription that makes a live switch reach this component, and a
 * `t` whose identity changes with the language, so a `useMemo`/`useCallback`
 * that lists `[t]` recomputes on a switch. Dockview renders panel contents
 * through portals, so a panel root needs its own `useT()` — App's does not
 * reach it.
 */
export function useT(): typeof t {
  const lang = useLanguage();
  // eslint-disable-next-line react-hooks/exhaustive-deps -- lang is the dependency on purpose
  return useMemo(() => ((a, b, c) => t(a as never, b as never, c)) as typeof t, [lang]);
}
