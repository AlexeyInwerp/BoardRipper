/**
 * Settings ▸ Library ▸ Scanning & Indexing ▸ Automatic linking.
 *
 * The master switch (`auto_bind`) and the rule ladder (`auto_bind_rules`),
 * with Preview (dry run, per-rule counts and samples) and Link now. Rules
 * are fixed in order — the user tunes and toggles, never reorders — and the
 * two loose ones are folder-bounded because similarity cannot be indexed.
 * Every automatic link remembers its rule, so links can be removed per rule.
 */

import { useCallback, useEffect, useState, type ReactNode } from 'react';
import { useT } from '../../i18n/react';
import { useDatabank } from '../../hooks/useDatabank';
import {
  databankStore, DEFAULT_AUTOBIND_RULES, AUTOBIND_RULE_LABEL, AUTOBIND_RADIUS_LABEL,
  type AutoBindRules, type AutoBindReport,
} from '../../store/databank-store';
import { boardStore } from '../../store/board-store';

const RULE_ORDER = ['exact', 'number', 'fuzzy', 'lone'] as const;

/** A sentence with form controls in it: the translated text keeps `{name}`
 *  markers (passed through as their own literal), which are swapped for the
 *  elements here, so the translator sees one sentence and may reorder it. */
function fillSlots(text: string, slots: Record<string, ReactNode>): ReactNode[] {
  return text.split(/(\{[A-Za-z]+\})/).map((piece, i) => {
    const m = /^\{([A-Za-z]+)\}$/.exec(piece);
    return m && m[1] in slots ? <span key={i} style={{ display: 'contents' }}>{slots[m[1]]}</span> : piece;
  });
}

function RadiusSelect({ value, onChange }: { value: number; onChange: (n: number) => void }) {
  const t = useT();
  return (
    <select value={value} onChange={e => onChange(Number(e.target.value))} className="autobind-radius">
      {[0, 1, 2].map(r => <option key={r} value={r}>{t(AUTOBIND_RADIUS_LABEL[r])}</option>)}
    </select>
  );
}

export function AutoBindSection() {
  const t = useT();
  const { backendAvailable, electronMode } = useDatabank();
  const [enabled, setEnabled] = useState(false);
  const [rules, setRules] = useState<AutoBindRules>(DEFAULT_AUTOBIND_RULES);
  const [loaded, setLoaded] = useState(false);
  const [report, setReport] = useState<AutoBindReport | null>(null);
  const [existing, setExisting] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState<'' | 'preview' | 'run' | 'delete'>('');
  const [note, setNote] = useState('');

  useEffect(() => {
    if (electronMode || !backendAvailable) return;
    fetch('/api/config')
      .then(r => r.ok ? r.json() : null)
      .then((cfg: Record<string, string> | null) => {
        if (cfg) {
          setEnabled(cfg.auto_bind === 'true');
          if (cfg.auto_bind_rules) {
            try { setRules({ ...DEFAULT_AUTOBIND_RULES, ...JSON.parse(cfg.auto_bind_rules) }); } catch { /* keep defaults */ }
          }
        }
        setLoaded(true);
      })
      .catch(() => setLoaded(true));
    // The DB's current per-rule counts, for the remove-by-rule row.
    void databankStore.previewAutoBind().then(r => { if (r) setExisting(r.existing ?? {}); });
  }, [backendAvailable, electronMode]);

  const persistRules = useCallback((next: AutoBindRules) => {
    setRules(next);
    setReport(null);
    void databankStore.setConfig('auto_bind_rules', JSON.stringify(next));
  }, []);

  const toggleMaster = async (on: boolean) => {
    setEnabled(on);
    await databankStore.setConfig('auto_bind', on ? 'true' : '');
  };

  const preview = async () => {
    setBusy('preview'); setNote('');
    try {
      const r = await databankStore.previewAutoBind(rules);
      if (r) { setReport(r); setExisting(r.existing ?? {}); }
      else setNote(t('settings.autobind.previewFailed', 'Preview failed — see the Debug panel.'));
    } finally { setBusy(''); }
  };

  const run = async () => {
    setBusy('run'); setNote('');
    try {
      const r = await databankStore.runAutoBind(rules);
      if (r) {
        setReport(r); setExisting(r.existing ?? {});
        setNote(t('settings.autobind.linkedNote', 'Linked {n} of {boards} unbound boards.', { n: r.inserted, boards: r.boards }));
        boardStore.addToast(t('settings.autobind.linkedToast', 'Linked {n, plural, one {# board} other {# boards}} to PDFs', { n: r.inserted }), 'info');
      } else setNote(t('settings.autobind.linkFailed', 'Linking failed — see the Debug panel.'));
    } finally { setBusy(''); }
  };

  const remove = async (rule: string) => {
    const question = rule === '*'
      ? t('settings.autobind.confirmRemoveAll', 'Remove every automatic link? Links you made by hand are kept.')
      // i18n: {rule} is the lower-case name of an automatic-linking rule, e.g. "similar name"
      : t('settings.autobind.confirmRemoveRule', 'Remove the links made by "{rule}"? Links you made by hand are kept.', { rule: ruleName(rule) });
    if (!confirm(question)) return;
    setBusy('delete');
    try {
      const r = await databankStore.deleteAutoBindings(rule);
      if (r) { setExisting(r.existing ?? {}); setNote(t('settings.autobind.removedNote', 'Removed {n, plural, one {# link} other {# links}}.', { n: r.deleted })); setReport(null); }
    } finally { setBusy(''); }
  };

  if (electronMode || !loaded) return null;

  const ruleName = (r: string) => { const ref = AUTOBIND_RULE_LABEL[r]; return ref ? t(ref) : r; };

  const existingTotal = Object.values(existing).reduce((a, b) => a + b, 0);

  return (
    <div className="settings-subsection autobind" data-testid="autobind-section">
      <div className="settings-subsection-label">{t('settings.autobind.title', 'Automatic linking')}</div>

      <div className="settings-row settings-toggle-row">
        <label className="settings-label" title={t('settings.autobind.enabledHint', 'Runs the rules below at the end of every scan, for boards that have no link yet')}>
          {t('settings.autobind.enabled', 'Link boards to PDFs during scans')}
        </label>
        <input type="checkbox" checked={enabled} onChange={e => toggleMaster(e.target.checked)} data-testid="autobind-enabled" />
      </div>

      <div className="autobind-rules">
        <label className="autobind-rule">
          <input type="checkbox" checked={rules.exact} onChange={e => persistRules({ ...rules, exact: e.target.checked })} />
          <span className="autobind-rule-name">{t('settings.autobind.rule.exact', '1. Same name')}</span>
          <span className="autobind-rule-hint">{t('settings.autobind.rule.exactHint', 'board.brd ↔ board.pdf, anywhere in the library')}</span>
        </label>
        <label className="autobind-rule">
          <input type="checkbox" checked={rules.number} onChange={e => persistRules({ ...rules, number: e.target.checked })} />
          <span className="autobind-rule-name">{t('settings.autobind.rule.number', '2. Board number in the PDF name')}</span>
          <span className="autobind-rule-hint">{t('settings.autobind.rule.numberHint', '820-01234.brd ↔ "820-01234 schematic.pdf", anywhere')}</span>
        </label>
        <label className="autobind-rule">
          <input type="checkbox" checked={rules.fuzzy.on} onChange={e => persistRules({ ...rules, fuzzy: { ...rules.fuzzy, on: e.target.checked } })} />
          <span className="autobind-rule-name">{t('settings.autobind.rule.fuzzy', '3. Similar name')}</span>
          <span className="autobind-rule-hint">
            {fillSlots(
              // i18n: {pct} is a number field, {radius} a folder-distance dropdown; keep both markers
              t('settings.autobind.rule.fuzzyHint', "at least {pct} % of the shorter name's words, within {radius}", { pct: '{pct}', radius: '{radius}' }),
              {
                pct: <input type="number" min={1} max={100} value={rules.fuzzy.min} className="autobind-pct"
                  onChange={e => persistRules({ ...rules, fuzzy: { ...rules.fuzzy, min: Math.max(1, Math.min(100, Number(e.target.value) || 1)) } })} />,
                radius: <RadiusSelect value={rules.fuzzy.radius} onChange={r => persistRules({ ...rules, fuzzy: { ...rules.fuzzy, radius: r } })} />,
              },
            )}
          </span>
        </label>
        <label className="autobind-rule">
          <input type="checkbox" checked={rules.lone.on} onChange={e => persistRules({ ...rules, lone: { ...rules.lone, on: e.target.checked } })} />
          <span className="autobind-rule-name">{t('settings.autobind.rule.lone', '4. Only PDF in the folder')}</span>
          <span className="autobind-rule-hint">
            {fillSlots(
              // i18n: {radius} is a folder-distance dropdown (same folder / share a parent folder …); keep the marker
              t('settings.autobind.rule.loneHint', 'within {radius}', { radius: '{radius}' }),
              { radius: <RadiusSelect value={rules.lone.radius} onChange={r => persistRules({ ...rules, lone: { ...rules.lone, radius: r } })} /> },
            )}
            {' '}
            <label className="autobind-sub">
              <input type="checkbox" checked={rules.lone.require_one_board}
                onChange={e => persistRules({ ...rules, lone: { ...rules.lone, require_one_board: e.target.checked } })} />
              {t('settings.autobind.rule.loneOneBoard', 'only if the folder has one board too')}
            </label>
          </span>
        </label>
        <p className="settings-hint">
          {t('settings.autobind.rulesHint', 'Links are made by the first rule that matches. Rules 3 and 4 can link the wrong PDF — preview first. Turning a rule on only adds links; turning it off removes nothing. Every link remembers its rule.')}
        </p>
      </div>

      <div className="settings-row-field">
        <span>{t('settings.autobind.unbound', 'Boards without a link')}</span>
        <span className="settings-pdfindex-actions">
          <button className="settings-action-btn" onClick={preview} disabled={busy !== ''} data-testid="autobind-preview">
            {busy === 'preview' ? t('settings.autobind.previewing', 'Previewing…') : t('settings.autobind.preview', 'Preview')}
          </button>
          <button className="settings-action-btn" onClick={run} disabled={busy !== ''} data-testid="autobind-run">
            {busy === 'run' ? t('settings.autobind.linking', 'Linking…') : t('settings.autobind.linkNow', 'Link now')}
          </button>
        </span>
      </div>

      {report && (
        <div className="autobind-report" data-testid="autobind-report">
          <div>
            {fillSlots(
              // i18n: preview result; {total} is shown bold
              t('settings.autobind.wouldLink', 'Would link {total} of {boards} unbound boards', { total: '{total}', boards: report.boards }),
              { total: <b>{report.total}</b> },
            )}
            {report.total > 0 && (
              <> — {RULE_ORDER.filter(r => report.counts[r]).map(r => `${ruleName(r)} ${report.counts[r]}`).join(' · ')}</>
            )}
          </div>
          {RULE_ORDER.filter(r => (report.samples[r] ?? []).length > 0).map(r => (
            <details key={r} className="autobind-samples">
              <summary>{t('settings.autobind.samples', '{rule} — {n, plural, one {# link} other {# links}}, examples', { rule: ruleName(r), n: report.counts[r] })}</summary>
              <ul>
                {report.samples[r].map(c => (
                  <li key={`${c.board_id}-${c.pdf_id}`} title={`${c.board_path} ↔ ${c.pdf_path}`}>
                    <span>{c.board_name}</span> ↔ <span>{c.pdf_name}</span>
                    {r === 'fuzzy' && <em> {c.shared?.length
                      ? t('settings.autobind.scoreShares', '{score} % · shares {words}', { score: c.score, words: c.shared.join(', ') })
                      : t('settings.autobind.score', '{score} %', { score: c.score })}</em>}
                  </li>
                ))}
              </ul>
            </details>
          ))}
        </div>
      )}

      {existingTotal > 0 && (
        <div className="autobind-existing" data-testid="autobind-existing">
          <span>{t('settings.autobind.existing', 'Automatic links in the database:')}</span>
          {Object.entries(existing).filter(([, n]) => n > 0).map(([r, n]) => (
            <span key={r} className="autobind-existing-item">
              {ruleName(r)} <b>{n}</b>
              <button type="button" onClick={() => remove(r)} disabled={busy !== ''} title={t('settings.autobind.removeTitle', 'Remove the {n, plural, one {# link} other {# links}} this rule made', { n })}>{/* i18n: small lower-case button beside one rule's link count */ t('settings.autobind.remove', 'remove')}</button>
            </span>
          ))}
          <button type="button" onClick={() => remove('*')} disabled={busy !== ''}>{/* i18n: small lower-case button: removes every automatic link */ t('settings.autobind.removeAll', 'remove all')}</button>
        </div>
      )}
      {note && <p className="settings-hint">{note}</p>}
    </div>
  );
}
