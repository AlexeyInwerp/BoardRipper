/**
 * VRAM marking decoder (Tools ▸ VRAM marking decoder).
 *
 * Type what is printed on a graphics-memory chip — a Micron FBGA code
 * (D8BGX), a Samsung / SK hynix part number, an Elpida "W…" marking, with a
 * `?` for a character that cannot be read — and get the part, memory type,
 * capacity per chip, speed grade, package, the total for the number of chips
 * on the board, and the boards the part was documented on.
 *
 * The catalog and every rule live in `tools/vram.ts` / `tools/vram-catalog.ts`
 * (pure, unit-tested); this file is the sidebar view. It is loaded lazily by
 * the Tools panel, which keeps the catalog out of the app's first load.
 * Ported from the stand-alone RipperDoc Werkstatt page; the wide ten-column
 * table became two-line rows because the Tools panel is a sidebar.
 */
import { Fragment, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { IconChevronDown, IconChevronRight, IconDownload, IconHelp, IconSortAscending, IconSortDescending } from '@tabler/icons-react';
import { VRAM_CATALOG } from '../../tools/vram-catalog';
import {
  buildVramIndex, searchVram, filterVram, sortVram, vramSizes, vramStats, vramFasterGrades, vramCsv,
  formatCapacity, formatDensity, formatOrganization, formatRate, boardExampleLabel, parseChipCount, normalizeMarking,
  micronDecoderUrl, hasSamsungTimingTables, isDisputedCode,
  VRAM_VENDORS, VRAM_GENS, VRAM_LINKS, NO_VRAM_FILTERS,
  type VramRecord, type VramFilters, type VramSortField, type VramVendor, type VramGen,
} from '../../tools/vram';
import { uiZoom } from '../../store/ui-zoom';
import { useT } from '../../i18n/react';
import { msg, type MessageRef } from '../../i18n';

/** The translator a component gets from `useT()`; helpers outside a component take it as a parameter. */
type TFn = ReturnType<typeof useT>;

const INDEX = buildVramIndex(VRAM_CATALOG);
const STATS = vramStats(VRAM_CATALOG);
const SIZES = vramSizes(VRAM_CATALOG);
const FASTER_GRADES = vramFasterGrades(VRAM_CATALOG);

/** Two of the lists the catalog draws on, linked by their own names. */
const SOURCE_SITES = [
  { name: 'Forterfix', url: VRAM_LINKS.forterfix },
  { name: 'xDevs', url: VRAM_LINKS.fbgaIndex },
];

/** Markings to try, one per naming scheme. */
const EXAMPLES = ['D8BGX', 'D8BZC', 'K4ZAF', 'H56G42', 'W2032'];

const SORT_FIELDS: { field: VramSortField; label: MessageRef }[] = [
  // i18n: sort choice: the order the list comes in, grouped by manufacturer
  { field: '', label: msg('tools.vram.sort.catalog', 'Catalog order') },
  // i18n: sort choice: what is printed on the chip (a code such as D8BGX), not the manufacturer
  { field: 'code', label: msg('tools.vram.sort.code', 'Marking') },
  // i18n: sort choice: manufacturer of the memory chip
  { field: 'vendor', label: msg('tools.vram.sort.vendor', 'Manufacturer') },
  // i18n: sort choice: memory type (GDDR6, GDDR5 …)
  { field: 'gen', label: msg('tools.vram.sort.gen', 'Memory type') },
  // i18n: sort choice: capacity of one chip
  { field: 'mb', label: msg('tools.vram.sort.mb', 'Capacity per chip') },
  // i18n: sort choice: rated data rate in Gb/s
  { field: 'rate', label: msg('tools.vram.sort.rate', 'Speed') },
  { field: 'volts', label: msg('tools.vram.sort.volts', 'Voltage') },
  // i18n: sort choice: device width, x16 or x32
  { field: 'width', label: msg('tools.vram.sort.width', 'I/O width') },
  { field: 'board', label: msg('tools.vram.sort.board', 'Example board') },
];

/** One guide section: a heading and its paragraphs. `backticks` mark chip markings, shown as code. */
const GUIDE: { title: MessageRef; body: MessageRef[] }[] = [
  {
    // i18n: guide heading; D8, D9, Z8, Z9 are the first two characters of Micron chip codes — keep them
    title: msg('tools.vram.guide.micron.title', 'Micron: D8, D9, Z8, Z9'),
    body: [
      // i18n: text between `backticks` is a chip marking — keep it and its backticks unchanged
      msg('tools.vram.guide.micron.lines', 'With two five-character groups, use the second. In `9YA77 D9WCR`, look up `D9WCR`. The five letters and digits require a lookup. Z codes here are engineering samples.'),
      // i18n: text between `backticks` is a part number — keep it and its backticks unchanged
      msg('tools.vram.guide.micron.part', '`MT61K256M32JE-21:T` has 256M × 32 bits = 1 GB. `512M32` gives 2 GB. Keep the extra 1 in `256M321JE` and the revision after the colon.'),
    ],
  },
  {
    // i18n: guide heading; K4 is how Samsung part numbers start — keep it
    title: msg('tools.vram.guide.samsung.title', 'Samsung: K4'),
    body: [
      // i18n: text between `backticks` is a part number or a piece of one — keep it and its backticks unchanged
      msg('tools.vram.guide.samsung.read', '`K4Z AF 32 5BC SC20` reads as GDDR6, 16 Gb, x32, 20 Gb/s. `K4Z80` gives 1 GB. `K4VAF` and `K4VCF` are GDDR7 with 2 and 3 GB.'),
      // i18n: text between `backticks` is a piece of a part number — keep it and its backticks unchanged
      msg('tools.vram.guide.samsung.older', '`K4G` is GDDR5. In this list `10`, `20`, `41` and `80` indicate 128, 256, 512 MB and 1 GB respectively. `HC28` on `K4G` means 7 Gb/s. `SC28` on `K4V` means 28 Gb/s. `K4W` graphics DDR3 and `K4J` GDDR3 are distinct.'),
    ],
  },
  {
    // i18n: guide heading; H5 is how SK hynix part numbers start — keep it
    title: msg('tools.vram.guide.hynix.title', 'SK hynix: H5'),
    body: [
      // i18n: text between `backticks` is a part number or a piece of one — keep it and its backticks unchanged
      msg('tools.vram.guide.hynix.read', '`H56G42AS6D X014` is a 2 GB GDDR6 chip at 18 Gb/s. On `H56G`, `G3` means 1 GB and `G4` means 2 GB. `S0` / `S2` / `S4` / `S6` / `S8` map to 12 / 14 / 16 / 18 / 20 Gb/s. `X014` alone does not give the speed.'),
      // i18n: text between `backticks` is a piece of a part number — keep it and its backticks unchanged
      msg('tools.vram.guide.hynix.older', '`H56C8H` and `H56CBM` indicate 1 GB and 2 GB. On the listed `H57G42` GDDR7 parts, `P2` and `P4` identify 28 and 32 Gb/s. Keep the entire revision and grade on older `H5GQ` and `H5GC` parts.'),
    ],
  },
  {
    title: msg('tools.vram.guide.elpida.title', 'Elpida and Qimonda'),
    body: [
      // i18n: text between `backticks` is a piece of a part number — keep it and its backticks unchanged
      msg('tools.vram.guide.elpida.read', 'Elpida often prints `W` in place of `EDW`. `W10` / `W20` / `W40` in these parts give 128 / 256 / 512 MB. On Qimonda, `IDGV` here means GDDR5 and `HYB18H` means GDDR3.'),
    ],
  },
  {
    title: msg('tools.vram.guide.boards.title', 'Using board examples'),
    body: [
      // i18n: `x32` is the device width as datasheets write it — keep it and its backticks unchanged
      msg('tools.vram.guide.boards.read', 'Count fitted chips, including rear packages. For mixed capacities, sum each group separately. `x32` is the device width. A board can use narrower modes. Follow the board links for specific examples.'),
    ],
  },
];

/**
 * Text with `backticked` markings → the markings as code, never translated by
 * the browser. A translation that lost one backtick would turn the rest of
 * its paragraph inside out (prose as code, codes as prose), so unpaired
 * backticks mean no code at all: the text is shown plain.
 */
function withCode(text: string): ReactNode[] {
  const parts = text.split('`');
  if (parts.length % 2 === 0) return [<Fragment key={0}>{parts.join('')}</Fragment>];
  return parts.map((part, i) => (i % 2 === 1
    ? <code key={i} translate="no">{part}</code>
    : <Fragment key={i}>{part}</Fragment>));
}

function ExternalLink({ href, children }: { href: string; children: ReactNode }) {
  return <a href={href} target="_blank" rel="noopener noreferrer">{children}</a>;
}

/** "8 chips · 16 GB", or nothing without a usable chip count. */
function totalFor(t: TFn, rec: VramRecord, chips: number): string {
  return chips
    ? t('tools.vram.row.total', '{n, plural, one {# chip} other {# chips}} · {total}', { n: chips, total: formatCapacity(rec.mb * chips) })
    : '';
}

function VramDetail({ rec, chips, onPickCode }: { rec: VramRecord; chips: number; onPickCode: (code: string) => void }) {
  const t = useT();
  const micron = micronDecoderUrl(rec.code);
  return (
    <div className="vram-detail" data-testid="vram-detail">
      <div className="vram-detail-part">
        <b translate="no">{rec.part}</b>
        <span translate="no">{rec.vendor} · {rec.gen}</span>
      </div>
      <div className="vram-facts">
        <span translate="no">{formatDensity(rec.mb)}</span>
        <span translate="no">{formatOrganization(rec)}</span>
        {rec.balls !== null && <span>{/* i18n: package of a memory chip: {n} solder balls */ t('tools.vram.detail.balls', '{n}-ball BGA', { n: rec.balls })}</span>}
        <span>{/* i18n: rated data rate of a memory chip; Gb/s is the unit — keep it */ t('tools.vram.detail.rate', '{rate} Gb/s per pin', { rate: rec.rate })}</span>
        {rec.volts
          ? <span translate="no">{rec.volts} V</span>
          : <span>{t('tools.vram.detail.voltsUnknown', 'voltage unverified')}</span>}
      </div>
      {chips > 0 && (
        <p className="vram-detail-total" data-testid="vram-detail-total">
          {/* i18n: {n} chips of {per} each make {total}; "equal packages" = every chip on the board is this part */ t('tools.vram.detail.total', '{n} × {per} = {total} with equal packages.', { n: chips, per: formatCapacity(rec.mb), total: formatCapacity(rec.mb * chips) })}
        </p>
      )}
      {rec.es && <p>{t('tools.vram.note.es', 'Engineering sample. Confirm the final specification separately.')}</p>}
      {rec.specialty && <p>{/* i18n: "suffix" = the letters after the speed grade in a part number, e.g. "N:A" */ t('tools.vram.note.specialty', 'Specialty grade. Retain the full application and revision suffix.')}</p>}
      {rec.crossRef && <p>{/* i18n: FBGA code = the five-character code Micron prints on a chip */ t('tools.vram.note.crossRef', 'Secondary cross-reference only. Confirm the FBGA code with Micron.')}</p>}
      {rec.note && <p className="vram-note">{rec.note}</p>}
      {rec.donors && (
        <div className="vram-donors" data-testid="vram-donors">
          <strong>{/* i18n: Micron's datasheet allows fitting a faster-rated chip in place of this one, run at this one's speed and voltage */ t('tools.vram.detail.fasterGrade', 'Micron permits a faster grade at the original limits')}</strong>
          <span className="vram-donor-list" translate="no">
            <span>{rec.code} →</span>
            {rec.donors.map((d, i) => (
              <Fragment key={d}>
                {i > 0 && <span className="vram-sep">/</span>}
                <button type="button" className="vram-link-btn" data-testid="vram-donor" onClick={() => onPickCode(d)}>{d}</button>
              </Fragment>
            ))}
          </span>
          <span>{t('tools.vram.detail.fasterGradeLimit', 'Same family and revision only. Verify board support.')}</span>
        </div>
      )}
      {rec.boards.length > 0 && (
        <>
          <div className="vram-subhead">{t('tools.vram.detail.boards', 'Board and device examples · capacity shown is the board total')}</div>
          <div className="vram-boards" translate="no">
            {rec.boards.map(b => (
              <ExternalLink key={b.url + b.name} href={b.url}>{boardExampleLabel(b)}</ExternalLink>
            ))}
          </div>
        </>
      )}
      <div className="vram-links">
        <ExternalLink href={rec.source}>{/* i18n: link to the datasheet or list the part's data comes from */ t('tools.vram.link.source', 'Part reference')}</ExternalLink>
        {micron && <ExternalLink href={micron}>{t('tools.vram.link.micronDecoder', 'Micron decoder')}</ExternalLink>}
        {micron && <ExternalLink href={VRAM_LINKS.fbgaIndex}>{/* i18n: link to a public list of Micron's five-character chip codes */ t('tools.vram.link.fbgaIndex', 'FBGA index')}</ExternalLink>}
        {hasSamsungTimingTables(rec.code) && <ExternalLink href={VRAM_LINKS.samsungTimings}>{/* i18n: link to the datasheet's timing tables */ t('tools.vram.link.timings', 'Timing tables')}</ExternalLink>}
      </div>
    </div>
  );
}

function VramGuide() {
  const t = useT();
  return (
    <div className="vram-guide" data-testid="vram-guide">
      <p className="vram-guide-formula">{t('tools.vram.guide.formula', 'Divide the density in Gb by 8 for GB per chip. Multiply by the number of populated packages. For example, 16 Gb × 6 chips ÷ 8 = 12 GB.')}</p>
      {GUIDE.map(section => (
        <Fragment key={section.title.key}>
          <div className="vram-subhead">{t(section.title)}</div>
          {section.body.map(line => <p key={line.key}>{withCode(t(line))}</p>)}
        </Fragment>
      ))}
      <div className="vram-subhead">{t('tools.vram.guide.faster.title', 'Documented faster grades')}</div>
      <p>{/* i18n: `:A` is a part revision — keep it and its backticks unchanged. The arrows are in the list that follows */ withCode(t('tools.vram.guide.faster.read', 'Micron allows these substitutions at the original operating limits within each listed `:A` family. Arrows run from original to replacement. The board and firmware still require validation.'))}</p>
      {FASTER_GRADES.map(g => (
        <p key={g.family} className="vram-guide-grades" translate="no">
          <ExternalLink href={g.url}>{g.family}</ExternalLink>
          {g.steps.map(s => <code key={s.code}>{s.code} → {s.donors.join(' / ')}</code>)}
        </p>
      ))}
      <div className="vram-links">
        <ExternalLink href={VRAM_LINKS.micronMarkings}>{t('tools.vram.link.micronMarkings', 'Micron markings')}</ExternalLink>
        <ExternalLink href={VRAM_LINKS.micronDecoder}>{/* i18n: link to Micron's online decoder for its five-character chip codes */ t('tools.vram.link.fbgaDecoder', 'FBGA decoder')}</ExternalLink>
        <ExternalLink href={VRAM_LINKS.samsungGddr6}>{t('tools.vram.link.samsungGddr6', 'Samsung GDDR6')}</ExternalLink>
        <ExternalLink href={VRAM_LINKS.hynixCodes}>{t('tools.vram.link.hynixCodes', 'SK hynix codes')}</ExternalLink>
        {SOURCE_SITES.map(site => (
          <span key={site.name} translate="no"><ExternalLink href={site.url}>{site.name}</ExternalLink></span>
        ))}
      </div>
    </div>
  );
}

/** Which row is unfolded: one the user picked, none, or — until they pick — the only result. */
type Picked = { code: string | null } | 'auto';

export default function VramDecoderTool() {
  const t = useT();
  const [query, setQuery] = useState('');
  const [filters, setFilters] = useState<VramFilters>(NO_VRAM_FILTERS);
  const [chipsText, setChipsText] = useState('8');
  const [sortField, setSortField] = useState<VramSortField>('');
  const [descending, setDescending] = useState(false);
  const [picked, setPicked] = useState<Picked>('auto');
  const [guideOpen, setGuideOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  // Where the clicked row was on screen, so it stays there when another
  // row's detail above it folds away.
  const anchorRef = useRef<{ code: string; top: number } | null>(null);
  // Set by a lookup that replaces the whole list; see the layout effect.
  const showFirstRef = useRef(false);

  const chips = parseChipCount(chipsText);
  const found = useMemo(() => searchVram(INDEX, query), [query]);
  const view = useMemo(() => sortVram(filterVram(found, filters), sortField, descending), [found, filters, sortField, descending]);
  const openCode = picked === 'auto' ? (view.length === 1 ? view[0].code : null) : picked.code;

  // Anything that changes the list starts over: the only result unfolds by itself.
  const changeQuery = (q: string) => { setQuery(q); setPicked('auto'); };
  const changeFilters = (patch: Partial<VramFilters>) => { setFilters(f => ({ ...f, ...patch })); setPicked('auto'); };
  const lookUp = (code: string) => {
    setQuery(code); setFilters(NO_VRAM_FILTERS); setSortField(''); setDescending(false); setPicked('auto');
    showFirstRef.current = true;
  };
  const reset = () => { setChipsText('8'); lookUp(''); inputRef.current?.focus(); };

  const toggleRow = (code: string, el: HTMLElement) => {
    anchorRef.current = { code, top: el.getBoundingClientRect().top };
    setPicked({ code: openCode === code ? null : code });
  };

  useLayoutEffect(() => {
    const root = rootRef.current;
    const scroller = root?.closest<HTMLElement>('.tools-panel');
    if (!root || !scroller) return;

    // A marking looked up from a Try chip or a faster-grade link: show its
    // row, wherever the list was scrolled to.
    if (showFirstRef.current) {
      showFirstRef.current = false;
      root.querySelector('[data-testid="vram-row"]')?.scrollIntoView({ block: 'nearest' });
    }

    const anchor = anchorRef.current;
    anchorRef.current = null;
    if (!anchor) return;
    const row = root.querySelector<HTMLElement>(`[data-code="${CSS.escape(anchor.code)}"]`);
    if (!row) return;
    // getBoundingClientRect() is in viewport pixels, scrollTop in the zoomed
    // body's own (`body { zoom: var(--ui-scale) }`): convert, or the scroll
    // overshoots at every interface scale but 100 %.
    const zoom = uiZoom();
    scroller.scrollTop += (row.getBoundingClientRect().top - anchor.top) / zoom;
    if (openCode !== anchor.code) return;
    // A detail that runs off the bottom is brought into view, as far as the
    // row's own head stays on screen.
    const panelBox = scroller.getBoundingClientRect();
    const rowBox = row.getBoundingClientRect();
    if (rowBox.bottom > panelBox.bottom) {
      scroller.scrollTop += Math.max(0, Math.min(rowBox.bottom - panelBox.bottom + 2, rowBox.top - panelBox.top)) / zoom;
    }
  }, [openCode, query]);

  const exportCsv = () => {
    const url = URL.createObjectURL(new Blob([vramCsv(view, chips)], { type: 'text/csv;charset=utf-8' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'VRAM-markings.csv';
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 3000);
  };

  let empty: ReactNode = null;
  if (view.length === 0) {
    const decoder = <ExternalLink href={VRAM_LINKS.micronDecoder}>{t('tools.vram.link.micronDecoder', 'Micron decoder')}</ExternalLink>;
    empty = found.length > 0
      ? <span>{t('tools.vram.empty.filters', 'No codes match these filters. Clear a filter or reset.')}</span>
      : isDisputedCode(query)
        ? <><span>{/* i18n: followed by a link named "Micron decoder" */ t('tools.vram.empty.disputed', 'Published capacity listings disagree for this code. Confirm the full part number here:')}</span> {decoder}</>
        : <><span>{/* i18n: "stem" = the first characters of a marking; followed by a link named "Micron decoder" */ t('tools.vram.empty.none', 'No match. Try a shorter stem, use ? for an unreadable character, or check here:')}</span> {decoder}</>;
  }

  return (
    <div className="vram-tool" data-testid="vram-tool" ref={rootRef}>
      <div className="vram-stats">
        {/* i18n: what the catalog holds; a "code" is one chip marking */ t('tools.vram.stats', '{codes, plural, one {# code} other {# codes}} including {samples, plural, one {# engineering sample} other {# engineering samples}} · {vendors, plural, one {# manufacturer} other {# manufacturers}} · {boards, plural, one {# board and device example} other {# board and device examples}}', STATS)}
      </div>

      <div className="vram-actions">
        <button type="button" className="vram-btn" data-testid="vram-guide-toggle" aria-expanded={guideOpen} onClick={() => setGuideOpen(o => !o)}>
          <IconHelp size={14} />
          <span>{t('tools.vram.guide.toggle', 'How to read a chip')}</span>
        </button>
        <button type="button" className="vram-btn" data-testid="vram-reset" onClick={reset}>
          <span>{/* i18n: button: clear the search, the filters and the sort order */ t('tools.vram.reset', 'Reset')}</span>
        </button>
        <button
          type="button" className="vram-icon-btn vram-export" data-testid="vram-export"
          disabled={view.length === 0}
          title={/* i18n: button: save the listed rows as a spreadsheet (CSV) file */ t('tools.vram.export', 'Export results as CSV')}
          aria-label={t('tools.vram.export', 'Export results as CSV')}
          onClick={exportCsv}
        >
          <IconDownload size={15} />
        </button>
      </div>
      {guideOpen && <VramGuide />}

      <input
        ref={inputRef}
        className="vram-search"
        data-testid="vram-search"
        type="search"
        spellCheck={false}
        autoComplete="off"
        autoCapitalize="characters"
        aria-label={t('tools.vram.search.label', 'Marking, part number or GPU')}
        placeholder={/* i18n: input placeholder; D8BGX and K4ZAF325BC are example chip markings, RTX 3070 a graphics card — keep them */ t('tools.vram.search.placeholder', 'D8BGX, K4ZAF325BC, RTX 3070…')}
        value={query}
        onChange={e => changeQuery(e.target.value)}
      />
      <div className="vram-try">
        <span>{/* i18n: label before a row of example chip markings the user can click */ t('tools.vram.try', 'Try')}</span>
        {EXAMPLES.map(code => (
          <button key={code} type="button" className="vram-chip" data-testid="vram-try" translate="no" onClick={() => lookUp(code)}>{code}</button>
        ))}
      </div>
      <div className="vram-hint">{t('tools.vram.search.hint', 'Use ? for one unreadable character. Spaces and hyphens are optional.')}</div>
      <div className="vram-hint">{/* i18n: "row" = one entry of the list below; clicking it unfolds the details */ t('tools.vram.rowHint', 'Open a row for the full part, ratings, boards and sources.')}</div>

      <div className="vram-filters">
        <label className="vram-field">
          <span>{t('tools.vram.filter.vendor', 'Manufacturer')}</span>
          <select data-testid="vram-filter-vendor" value={filters.vendor} onChange={e => changeFilters({ vendor: e.target.value as VramVendor | '' })}>
            <option value="">{/* i18n: filter choice: every manufacturer */ t('tools.vram.filter.vendorAll', 'All makes')}</option>
            {VRAM_VENDORS.map(v => <option key={v} value={v} translate="no">{v}</option>)}
          </select>
        </label>
        <label className="vram-field">
          <span>{t('tools.vram.filter.gen', 'Memory type')}</span>
          <select data-testid="vram-filter-gen" value={filters.gen} onChange={e => changeFilters({ gen: e.target.value as VramGen | '' })}>
            <option value="">{/* i18n: filter choice: every memory type (GDDR7, GDDR6 …) */ t('tools.vram.filter.genAll', 'All types')}</option>
            {VRAM_GENS.map(g => <option key={g} value={g} translate="no">{g}</option>)}
          </select>
        </label>
        <label className="vram-field">
          <span>{/* i18n: filter label: capacity of one memory chip */ t('tools.vram.filter.mb', 'Per chip')}</span>
          <select data-testid="vram-filter-mb" value={filters.mb} onChange={e => changeFilters({ mb: Number(e.target.value) })}>
            <option value={0}>{/* i18n: filter choice: every chip capacity */ t('tools.vram.filter.mbAll', 'All sizes')}</option>
            {SIZES.map(mb => <option key={mb} value={mb} translate="no">{formatCapacity(mb)}</option>)}
          </select>
        </label>
        <label className="vram-field vram-field-chips">
          <span>{/* i18n: label of a number field: how many memory chips the board has */ t('tools.vram.chips', 'Chip count')}</span>
          <input
            data-testid="vram-chips"
            type="number" step={1} min={1} max={128} inputMode="numeric"
            value={chipsText}
            onChange={e => setChipsText(e.target.value)}
          />
        </label>
      </div>

      <div className="vram-bar">
        <label className="vram-check">
          <input type="checkbox" data-testid="vram-with-boards" checked={filters.withBoards} onChange={e => changeFilters({ withBoards: e.target.checked })} />
          <span>{t('tools.vram.filter.withBoards', 'With board examples')}</span>
        </label>
        <span className="vram-sort">
          <select
            data-testid="vram-sort"
            aria-label={/* i18n: label of the list's sort choice */ t('tools.vram.sort.label', 'Sort by')}
            value={sortField}
            onChange={e => { setSortField(e.target.value as VramSortField); setDescending(false); setPicked('auto'); }}
          >
            {SORT_FIELDS.map(s => <option key={s.field} value={s.field}>{t(s.label)}</option>)}
          </select>
          <button
            type="button" className="vram-icon-btn" data-testid="vram-sort-dir"
            disabled={!sortField}
            aria-pressed={descending}
            title={descending
              ? /* i18n: sort direction, largest first */ t('tools.vram.sort.descending', 'Descending')
              : /* i18n: sort direction, smallest first */ t('tools.vram.sort.ascending', 'Ascending')}
            onClick={() => { setDescending(d => !d); setPicked('auto'); }}
          >
            {descending ? <IconSortDescending size={15} /> : <IconSortAscending size={15} />}
          </button>
        </span>
      </div>

      <div className="vram-count" data-testid="vram-count" role="status" aria-live="polite">
        <b>{/* i18n: how many list rows are shown; a "code" is one chip marking in the catalog */ t('tools.vram.count', '{shown} of {total, plural, one {# code} other {# codes}}', { shown: view.length, total: VRAM_CATALOG.length })}</b>
        <span>
          {chips
            ? t('tools.vram.count.total', 'Total for {n, plural, one {# chip} other {# equal chips}}', { n: chips })
            : t('tools.vram.count.noChips', 'Enter 1–128 chips')}
        </span>
      </div>

      <div className="vram-list" data-testid="vram-list">
        {view.map(rec => {
          const open = openCode === rec.code;
          const showPart = normalizeMarking(rec.part) !== normalizeMarking(rec.code);
          const board = rec.boards[0]?.name.split(' · ')[0];
          const total = totalFor(t, rec, chips);
          return (
            <div key={rec.code} className={`vram-row${open ? ' open' : ''}`} data-testid="vram-row" data-code={rec.code}>
              <button type="button" className="vram-row-head" aria-expanded={open} onClick={e => toggleRow(rec.code, e.currentTarget.parentElement!)}>
                <span className="vram-row-line">
                  <span className="vram-row-id">
                    {open ? <IconChevronDown size={12} /> : <IconChevronRight size={12} />}
                    <span className="vram-code" translate="no">{rec.code}</span>
                    {rec.es
                      ? <span className="vram-flag" translate="no" title={t('tools.vram.flag.esTitle', 'Engineering sample')}>ES</span>
                      : rec.verify && <span className="vram-flag vram-flag-check">{/* i18n: short tag on a list row: this entry comes from a secondary source and should be checked */ t('tools.vram.flag.check', 'Check')}</span>}
                  </span>
                  <span className="vram-row-facts" translate="no">
                    <span>{rec.gen}</span>
                    <span className="vram-per">{formatCapacity(rec.mb)}</span>
                    <span>{formatRate(rec.rate)}</span>
                  </span>
                </span>
                <span className="vram-row-line vram-row-sub">
                  <span className="vram-part" translate="no">{showPart ? rec.part : rec.vendor}</span>
                  {total && <span className="vram-total" data-testid="vram-row-total">{total}</span>}
                </span>
                {board && (
                  <span className="vram-row-line vram-row-board" translate="no">
                    <span>{board}</span>
                    {rec.boards.length > 1 && <span className="vram-more">+{rec.boards.length - 1}</span>}
                  </span>
                )}
              </button>
              {open && <VramDetail rec={rec} chips={chips} onPickCode={lookUp} />}
            </div>
          );
        })}
        {empty && <div className="vram-empty" data-testid="vram-empty">{empty}</div>}
      </div>

      <p className="vram-foot">{/* i18n: GB, MB, Gb, Mb, Gb/s and V are units — keep them as written */ t('tools.vram.foot', 'GB and MB show capacity. Gb and Mb show density in bits. Gb/s gives the rated data rate per pin. V is the nominal supply for the listed grade where known. Board totals assume equal, fully used packages on both sides combined. Board revisions may differ.')}</p>
    </div>
  );
}
