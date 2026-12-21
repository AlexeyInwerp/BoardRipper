/**
 * CPU and chipset code decoder (Tools ▸ CPU and chipset code decoder).
 *
 * Type the code printed on a processor or chipset — an Intel S-Spec such as
 * SRKMA, an AMD order code such as YM3500C4T4MFG or 100-000000295, with `?`
 * for a character that cannot be read — or a model name, and get what the
 * part is: model, codename, cores, power, socket or package, stepping.
 *
 * Every entry says where it comes from. Most are the manufacturer's own
 * table or document; the few that are not carry a Check flag and say so. The
 * catalog and the search rules live in `tools/chip-codes.ts` (pure,
 * unit-tested); this file is the sidebar view, loaded through `LazyTool`.
 *
 * Intel processor S-Specs are not in the catalog yet (Intel publishes them
 * only in its product database, which cannot be read automatically); a code
 * that looks like one gets a link to look it up there.
 */
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconChevronDown, IconChevronRight } from '@tabler/icons-react';
import { CHIP_CATALOG } from '../../tools/chip-codes-catalog';
import {
  buildChipIndex, searchChips, filterChips, chipStats, chipsSharingCode, looksLike, intelSearchUrl,
  formatClock, formatPower, formatCores, formatCode, NO_CHIP_FILTERS,
  type ChipRecord, type ChipFilters, type ChipKind, type ChipVendor,
} from '../../tools/chip-codes';
import { uiZoom } from '../../store/ui-zoom';
import { useT } from '../../i18n/react';
import { msg, type MessageRef } from '../../i18n';

const INDEX = buildChipIndex(CHIP_CATALOG);
const STATS = chipStats(CHIP_CATALOG);

/** Codes and a name to try: an Intel chipset, both forms of AMD order code, a model. */
const EXAMPLES = ['SRKMA', 'SRM8M', 'YM3500C4T4MFG', '100-000000295', '5800H'];

const KINDS: { kind: ChipKind | ''; label: MessageRef }[] = [
  // i18n: filter choice: processors and chipsets alike
  { kind: '', label: msg('tools.chip.kind.all', 'All') },
  { kind: 'cpu', label: msg('tools.chip.kind.cpu', 'Processors') },
  // i18n: filter choice: chipsets (Intel calls its chipset a PCH)
  { kind: 'pch', label: msg('tools.chip.kind.pch', 'Chipsets') },
];

/** Rows shown before "Show all": a model name such as "Ryzen" matches hundreds. */
const ROWS_SHOWN = 60;

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/** The second line of a row: what tells one part from its neighbours at a glance. */
function summary(rec: ChipRecord): string {
  const facts = rec.kind === 'cpu'
    ? [rec.codename, formatCores(rec), formatPower(rec.tdpW), rec.socket]
    : [rec.series, rec.segments?.join(', '), rec.stepping];
  return facts.filter(Boolean).join(' · ');
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <>
      <dt>{label}</dt>
      <dd translate="no">{children}</dd>
    </>
  );
}

function ChipDetail({ rec, onPick }: { rec: ChipRecord; onPick: (query: string) => void }) {
  const t = useT();
  const shared = chipsSharingCode(INDEX, rec);
  const clock = formatClock(rec);
  const cores = formatCores(rec);
  // Two lines, so each text gets its own translator note.
  const codeLabel = rec.vendor === 'Intel'
    // i18n: label: the code Intel prints on a chip
    ? t('tools.chip.fact.sspec', 'S-Spec')
    // i18n: label: the order code AMD prints on a chip
    : t('tools.chip.fact.orderCode', 'Order code');
  return (
    <div className="chip-detail" data-testid="chip-detail">
      <dl className="chip-facts">
        <Fact label={codeLabel}>
          {rec.codes.map(formatCode).join(', ')}
        </Fact>
        {rec.part && <Fact label={t('tools.chip.fact.part', 'Part number')}>{rec.part}</Fact>}
        {rec.series && <Fact label={/* i18n: label: product series, e.g. "Ryzen 5000 Series", "700 Series" */ t('tools.chip.fact.series', 'Series')}>{rec.series}</Fact>}
        {rec.codename && <Fact label={/* i18n: label: the maker's internal name of a chip design, e.g. "Cezanne" */ t('tools.chip.fact.codename', 'Codename')}>{rec.codename}</Fact>}
        {rec.segments && <Fact label={/* i18n: label: the market a part is made for (laptops, desktops, workstations) */ t('tools.chip.fact.segment', 'Made for')}>{rec.segments.join(', ')}</Fact>}
        {cores && <Fact label={t('tools.chip.fact.cores', 'Cores / threads')}>{cores}</Fact>}
        {clock && <Fact label={/* i18n: label: processor clock frequency, base to boost */ t('tools.chip.fact.clock', 'Clock')}>{clock}</Fact>}
        {rec.tdpW && <Fact label={/* i18n: label: a processor's rated power (TDP) */ t('tools.chip.fact.power', 'Power')}>{formatPower(rec.tdpW)}</Fact>}
        {rec.socket && <Fact label={/* i18n: label: the socket a processor plugs into, or its solder-on package */ t('tools.chip.fact.socket', 'Socket / package')}>{rec.socket}</Fact>}
        {rec.stepping && <Fact label={/* i18n: label: silicon revision of a chip, e.g. "B1" */ t('tools.chip.fact.stepping', 'Stepping')}>{rec.stepping}</Fact>}
        {rec.node && <Fact label={/* i18n: label: manufacturing process, e.g. "7 nm" */ t('tools.chip.fact.node', 'Process')}>{rec.node}</Fact>}
        {rec.graphics && <Fact label={t('tools.chip.fact.graphics', 'Graphics')}>{rec.graphics}</Fact>}
        {rec.launch && <Fact label={/* i18n: label: when the part came to market */ t('tools.chip.fact.launch', 'Launched')}>{rec.launch}</Fact>}
        {rec.aliases && <Fact label={/* i18n: label: codes printed on the retail box rather than on the chip */ t('tools.chip.fact.boxCodes', 'On the box')}>{rec.aliases.join(', ')}</Fact>}
      </dl>
      {shared.length > 0 && (
        <div className="chip-shared" data-testid="chip-shared">
          <span>{/* i18n: {maker} is AMD or Intel; followed by a list of model names */ t('tools.chip.shared', '{maker} lists the same code for:', { maker: rec.vendor })}</span>
          <span className="chip-shared-list" translate="no">
            {shared.map(o => (
              <button key={o.name} type="button" className="vram-link-btn" data-testid="chip-shared-model" onClick={() => onPick(o.name)}>{o.name}</button>
            ))}
          </span>
        </div>
      )}
      {rec.sourceKind === 'secondary' && (
        <p className="chip-secondary" data-testid="chip-secondary">
          {t('tools.chip.secondary', 'From a secondary source, not from the manufacturer. Confirm it before relying on it.')}
        </p>
      )}
      <div className="vram-links">
        <ExternalLink href={rec.source}>{/* i18n: link to the page or document an entry was taken from */ t('tools.chip.link.source', 'Source')}</ExternalLink>
        {rec.vendor === 'Intel' && <ExternalLink href={intelSearchUrl(rec.codes[0].code)}>{/* i18n: link: search Intel's own product database for this code */ t('tools.chip.link.intel', 'Look up at Intel')}</ExternalLink>}
      </div>
      {rec.sourceNote && <p className="chip-source-note" translate="no">{rec.sourceNote}</p>}
    </div>
  );
}

export default function ChipCodeDecoderTool() {
  const t = useT();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<ChipFilters>(NO_CHIP_FILTERS);
  // Which row is unfolded: one the user picked, none, or — until they pick — the only result.
  const [picked, setPicked] = useState<{ key: string | null } | 'auto'>('auto');
  const [showAll, setShowAll] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const anchorRef = useRef<{ key: string; top: number } | null>(null);

  const found = useMemo(() => searchChips(INDEX, query), [query]);
  const view = useMemo(() => filterChips(found, filters), [found, filters]);
  const shown = showAll ? view : view.slice(0, ROWS_SHOWN);
  // A part has no single code, so a row is known by its place in the catalog.
  const keyOf = (rec: ChipRecord) => `${rec.kind}:${rec.name}:${rec.codes[0].code}`;
  const openKey = picked === 'auto' ? (view.length === 1 ? keyOf(view[0]) : null) : picked.key;

  const changeQuery = (q: string) => { setQuery(q); setPicked('auto'); setShowAll(false); };
  const changeFilters = (patch: Partial<ChipFilters>) => { setFilters(f => ({ ...f, ...patch })); setPicked('auto'); setShowAll(false); };
  const lookUp = (q: string) => { setQuery(q); setFilters(NO_CHIP_FILTERS); setPicked('auto'); setShowAll(false); };
  const reset = () => { lookUp(''); inputRef.current?.focus(); };

  const toggleRow = (key: string, el: HTMLElement) => {
    anchorRef.current = { key, top: el.getBoundingClientRect().top };
    setPicked({ key: openKey === key ? null : key });
  };

  // Keep the clicked row where it was when another row's detail folds away
  // above it. Rects are viewport pixels, scrollTop the zoomed body's own.
  useLayoutEffect(() => {
    const anchor = anchorRef.current;
    anchorRef.current = null;
    const root = rootRef.current;
    const scroller = root?.closest<HTMLElement>('.tools-panel');
    if (!anchor || !root || !scroller) return;
    const row = [...root.querySelectorAll<HTMLElement>('[data-testid="chip-row"]')].find(el => el.dataset.key === anchor.key);
    if (!row) return;
    const zoom = uiZoom();
    scroller.scrollTop += (row.getBoundingClientRect().top - anchor.top) / zoom;
    if (openKey !== anchor.key) return;
    const panelBox = scroller.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    if (rowBox.bottom > panelBox.bottom) {
      scroller.scrollTop += Math.max(0, Math.min(rowBox.bottom - panelBox.bottom + 2, rowBox.top - panelBox.top)) / zoom;
    }
  }, [openKey]);

  let empty: ReactNode = null;
  if (view.length === 0) {
    const kind = looksLike(query);
    empty = found.length > 0
      ? <span>{t('tools.chip.empty.filters', 'Nothing matches these filters. Clear a filter or reset.')}</span>
      : kind === 'intel-sspec'
        ? (
          <>
            <span data-testid="chip-empty-intel">{/* i18n: S-Spec = the code Intel prints on a chip; followed by a link named "Look up at Intel" */ t('tools.chip.empty.intel', 'This looks like an Intel S-Spec, and it is not in the catalog. Intel processor codes are not included yet: Intel publishes them only in its own product database.')}</span>
            {' '}
            <ExternalLink href={intelSearchUrl(query)}>{t('tools.chip.link.intel', 'Look up at Intel')}</ExternalLink>
          </>
        )
        : <span>{/* i18n: "?" is typed by the user in place of a character they cannot read */ t('tools.chip.empty.none', 'No match. Try fewer characters, use ? for an unreadable one, or type the model name.')}</span>;
  }

  return (
    <div className="vram-tool chip-tool" data-testid="chip-tool" ref={rootRef}>
      <div className="vram-stats">
        {/* i18n: what the catalog holds; a "code" is one marking printed on a chip */ t('tools.chip.stats', '{processors, plural, one {# AMD processor} other {# AMD processors}} · {chipsets, plural, one {# Intel chipset code} other {# Intel chipset codes}} · {codes, plural, one {# code} other {# codes}} in all', STATS)}
      </div>
      <div className="vram-hint" data-testid="chip-scope">
        {/* i18n: S-Spec = the code Intel prints on a chip */ t('tools.chip.scope', 'Intel processor codes (S-Spec) are not included yet. Intel chipset codes are.')}
      </div>

      <div className="vram-actions">
        <button type="button" className="vram-btn" data-testid="chip-reset" onClick={reset}>
          <span>{/* i18n: button: clear the search and the filters */ t('tools.chip.reset', 'Reset')}</span>
        </button>
      </div>

      <input
        ref={inputRef}
        className="vram-search"
        data-testid="chip-search"
        type="search"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="characters"
        aria-label={/* i18n: what the search field takes: the code printed on a chip, or a model name */ t('tools.chip.search.label', 'Code on the chip, or model')}
        placeholder={/* i18n: input placeholder; SRKMA and 100-000000295 are example chip codes, Ryzen 5 5600H a processor — keep them */ t('tools.chip.search.placeholder', 'SRKMA, 100-000000295, Ryzen 5 5600H…')}
        value={query}
        onChange={e => changeQuery(e.target.value)}
      />
      <div className="vram-try">
        <span>{/* i18n: label before a row of example chip codes the user can click */ t('tools.chip.try', 'Try')}</span>
        {EXAMPLES.map(code => (
          <button key={code} type="button" className="vram-chip" data-testid="chip-try" translate="no" onClick={() => lookUp(code)}>{code}</button>
        ))}
      </div>
      <div className="vram-hint">{t('tools.chip.search.hint', 'Use ? for one unreadable character. Spaces and hyphens are optional.')}</div>

      <div className="vram-bar">
        <span className="chip-kinds" role="group" aria-label={/* i18n: label of a filter: processors or chipsets */ t('tools.chip.kind.label', 'Kind of part')}>
          {KINDS.map(k => (
            <button
              key={k.kind || 'all'} type="button" className="vram-btn" data-testid={`chip-kind-${k.kind || 'all'}`}
              aria-pressed={filters.kind === k.kind}
              onClick={() => changeFilters({ kind: k.kind })}
            >
              <span>{t(k.label)}</span>
            </button>
          ))}
        </span>
        <span className="vram-sort">
          <select
            data-testid="chip-vendor"
            aria-label={t('tools.chip.vendor.label', 'Manufacturer')}
            value={filters.vendor}
            onChange={e => changeFilters({ vendor: e.target.value as ChipVendor | '' })}
          >
            <option value="">{/* i18n: filter choice: every manufacturer */ t('tools.chip.vendor.all', 'All makers')}</option>
            <option value="AMD" translate="no">AMD</option>
            <option value="Intel" translate="no">Intel</option>
          </select>
        </span>
      </div>

      <div className="vram-count" data-testid="chip-count" role="status" aria-live="polite">
        <b>{/* i18n: how many list rows match; an "entry" is one processor or chipset */ t('tools.chip.count', '{shown} of {total, plural, one {# entry} other {# entries}}', { shown: view.length, total: CHIP_CATALOG.length })}</b>
      </div>

      <div className="vram-list" data-testid="chip-list">
        {shown.map(rec => {
          const key = keyOf(rec);
          const open = openKey === key;
          return (
            <div key={key} className={`vram-row${open ? ' open' : ''}`} data-testid="chip-row" data-key={key} data-name={rec.name}>
              <button type="button" className="vram-row-head" aria-expanded={open} onClick={e => toggleRow(key, e.currentTarget.parentElement!)}>
                <span className="vram-row-line">
                  <span className="vram-row-id">
                    {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                    <span className="vram-code" translate="no">{rec.name}</span>
                    {rec.sourceKind === 'secondary' && (
                      <span className="vram-flag vram-flag-check" title={t('tools.chip.flag.checkTitle', 'From a secondary source')}>
                        {/* i18n: short tag on a list row: this entry is not from the manufacturer and should be checked */ t('tools.chip.flag.check', 'Check')}
                      </span>
                    )}
                  </span>
                  <span className="vram-row-facts" translate="no">
                    <span>{rec.vendor}</span>
                  </span>
                </span>
                <span className="vram-row-line vram-row-sub">
                  <span className="vram-part chip-codes" translate="no">{rec.codes.map(c => c.code).join('  ')}</span>
                </span>
                <span className="vram-row-line vram-row-board" translate="no">
                  <span>{summary(rec)}</span>
                </span>
              </button>
              {open && <ChipDetail rec={rec} onPick={lookUp} />}
            </div>
          );
        })}
        {!showAll && view.length > ROWS_SHOWN && (
          <button type="button" className="chip-more" data-testid="chip-more" onClick={() => setShowAll(true)}>
            {t('tools.chip.showAll', 'Show all {n}', { n: view.length })}
          </button>
        )}
        {empty && <div className="vram-empty" data-testid="chip-empty">{empty}</div>}
      </div>

      <p className="vram-foot">
        {t('tools.chip.foot', 'AMD processors are from AMD’s own specification table. Intel chipset codes are from Intel’s specification updates; a few older ones come from a secondary source and are marked Check. Each entry links to its source.')}
      </p>
    </div>
  );
}
