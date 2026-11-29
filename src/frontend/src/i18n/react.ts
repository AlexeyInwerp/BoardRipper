import { useSyncExternalStore } from 'react';
import { getLanguage, subscribeLanguage, t, type UiLang } from './index';

/** The current interface language; the component re-renders when it changes. */
export function useLanguage(): UiLang {
  return useSyncExternalStore(subscribeLanguage, getLanguage, () => 'en' as UiLang);
}

/**
 * `const t = useT();` at the top of every component that shows translated
 * text. It is the plain `t`, plus the subscription that makes a live language
 * switch reach this component.
 */
export function useT(): typeof t {
  useLanguage();
  return t;
}
