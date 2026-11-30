import { LANGUAGES, setLanguage, type UiLang } from '../i18n';
import { useLanguage, useT } from '../i18n/react';

/**
 * Settings ▸ Interface ▸ Language. Native names, never translated — a user
 * who landed in the wrong language must still recognise their own. `pseudo`
 * (dev builds only) is the layout-test locale: English, accented, 35 % longer.
 */
export function LanguageSelect() {
  const lang = useLanguage();
  const t = useT();
  return (
    <div className="language-select-row">
    <select
      className="language-select"
      data-testid="language-select"
      aria-label={t('settings.interface.language', 'Language')}
      value={lang}
      onChange={e => setLanguage(e.target.value as UiLang)}
    >
      {LANGUAGES.map(l => <option key={l.id} value={l.id} translate="no">{l.name}</option>)}
      {import.meta.env.DEV && <option value="pseudo" translate="no">[Þšëüðö] (layout test)</option>}
    </select>
    {lang !== 'en' && (
      <div className="settings-hint" data-testid="language-note">
        {t('settings.interface.languageNote', 'Translation in progress: parts of the interface are still in English, and most texts are machine-translated and not yet checked by a person. Corrections are welcome on GitHub.')}
      </div>
    )}
    </div>
  );
}
