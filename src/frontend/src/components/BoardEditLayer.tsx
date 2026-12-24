/**
 * What the board editor adds on top of a board while its panel is up: the
 * right-click menu, the keys, and the chip that says editing is on.
 *
 * The keys follow KiCad where the app leaves them free — R / Shift+R turn
 * counter-clockwise / clockwise, M picks up, F flips, Del deletes, ⌘D
 * duplicates. KiCad's A (add) is this app's pan-left, so adding is P, as in
 * Altium's Place.
 */
import { useEffect, useSyncExternalStore } from 'react';
import { IconPencil, IconX } from '@tabler/icons-react';
import { QuickMenu, type QuickMenuItem } from './QuickMenu';
import { leaveEditMode } from './Sidebar.utils';
import { boardEditStore } from '../store/board-edit-store';
import { saveEdited } from '../store/board-edit-save';
import { boardStore } from '../store/board-store';
import { getDockviewApi } from '../store/dockview-api';
import { isMac } from '../store/keyboard-shortcuts';
import { PRESETS, presetById, type PresetRow } from '../editor/part-presets';
import { useT } from '../i18n/react';

type TFn = ReturnType<typeof useT>;

const subscribe = (cb: () => void) => boardEditStore.subscribe(cb);
const snap = () => boardEditStore.snapshot;

const MOD = isMac ? '⌘' : 'Ctrl+';
const SHIFT = isMac ? '⇧' : 'Shift+';

const ROWS: PresetRow[] = ['resistor', 'capacitor', 'inductor', 'ferrite', 'fuse', 'diode', 'sot', 'ic', 'bga'];
function rowLabel(t: TFn, r: PresetRow): string {
  switch (r) {
    case 'resistor': return t('edit.kind.resistor', 'Resistor');
    case 'capacitor': return t('edit.kind.capacitor', 'Capacitor');
    case 'inductor': return t('edit.kind.inductor', 'Inductor');
    case 'ferrite': return t('edit.kind.ferrite', 'Ferrite bead');
    case 'fuse': return t('edit.kind.fuse', 'Fuse');
    case 'diode': return t('edit.kind.diode', 'Diode SOD');
    case 'sot': return t('edit.kind.sot', 'SOT');
    case 'ic': return t('edit.kind.ic', 'IC');
    case 'bga': return 'BGA';
  }
}

function run(t: TFn, f: () => void) {
  try { f(); } catch (e) { boardStore.addToast(t('toast.edit.failed', 'Not done: {error}', { error: (e as Error).message })); }
}

function EditMenu() {
  const t = useT();
  const m = boardEditStore.menu;
  if (!m) return null;
  const pi = m.partIndex;
  const part = pi != null ? boardStore.getTab(m.tabId)?.board?.parts[pi] : null;
  const items: QuickMenuItem[] = [];
  if (part && pi != null) {
    const angle = boardEditStore.shownAngle(pi, m.tabId), step = boardEditStore.step;
    items.push(
      { kind: 'header', label: `${part.name}${angle ? ` · ${angle}°` : ''}` },
      { kind: 'choice', label: t('edit.menu.turnTo', 'Turn to'), value: String(angle), testId: 'edit-menu-angle',
        options: [0, 45, 90, 135, 180, 225, 270, 315].map(a => ({ value: String(a), label: `${a}°` })),
        onChange: v => run(t, () => boardEditStore.setAngle(pi, Number(v), m.tabId)) },
      { label: t('edit.menu.ccw', 'Turn left by {step}°', { step }), keys: 'R', testId: 'edit-menu-ccw', onSelect: () => run(t, () => boardEditStore.turnOnScreen(pi, step, m.tabId)) },
      { label: t('edit.menu.cw', 'Turn right by {step}°', { step }), keys: `${SHIFT}R`, testId: 'edit-menu-cw', onSelect: () => run(t, () => boardEditStore.turnOnScreen(pi, -step, m.tabId)) },
      { label: t('edit.menu.move', 'Move'), keys: 'M', testId: 'edit-menu-move', onSelect: () => run(t, () => boardEditStore.pickUp(pi, m.tabId)) },
      { label: t('edit.menu.flip', 'Flip to the other side'), keys: 'F', testId: 'edit-menu-flip', onSelect: () => run(t, () => boardEditStore.flip(pi, m.tabId)) },
      { label: t('edit.menu.duplicate', 'Duplicate'), keys: `${MOD}D`, testId: 'edit-menu-duplicate', onSelect: () => run(t, () => boardEditStore.duplicate(pi, m.tabId)) },
      { label: t('edit.menu.delete', 'Delete'), keys: isMac ? '⌫' : 'Del', testId: 'edit-menu-delete', onSelect: () => run(t, () => boardEditStore.remove(pi, m.tabId)) },
      { kind: 'sep' },
    );
  }
  if (boardEditStore.enabled) items.push({ label: t('edit.menu.stop', 'Stop placing'), keys: 'Esc', testId: 'edit-menu-stop', onSelect: () => { boardEditStore.cancel(); boardEditStore.cancel(); } }, { kind: 'sep' });
  items.push({ kind: 'header', label: t('edit.menu.add', 'Add a part here') });
  const last = boardEditStore.draft.presetId;
  for (const r of ROWS) {
    items.push({
      kind: 'choice', label: rowLabel(t, r), value: last, closes: true, testId: 'edit-menu-add',
      options: PRESETS.filter(p => p.row === r).map(p => ({ value: p.id, label: p.size, hint: p.label })),
      onChange: id => run(t, () => boardEditStore.addHere(id, m)),
    });
  }
  items.push({ kind: 'sep' }, { label: t('edit.menu.other', 'Other board actions…'), testId: 'edit-menu-other', onSelect: () => setTimeout(m.other, 0) });
  return <QuickMenu x={m.x} y={m.y} items={items} ariaLabel={t('edit.menu.aria', 'Edit the board')} testId="edit-menu" onClose={() => boardEditStore.closeMenu()} />;
}

/** Typing somewhere: letters belong to the field. */
const typing = (el: Element | null) => !!el && (['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) || (el as HTMLElement).isContentEditable);

function useEditKeys() {
  const t = useT();
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!boardEditStore.active) return;
      // ⌘S saves the copy, from a field too: leaving the field commits it first.
      if ((isMac ? e.metaKey && !e.ctrlKey : e.ctrlKey && !e.metaKey) && !e.altKey && !e.shiftKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        if (typing(document.activeElement)) (document.activeElement as HTMLElement).blur();
        const s = boardEditStore.saveState();
        if (!e.repeat && s.live && s.unsaved > 0) void saveEdited();
        return;
      }
      if (typing(document.activeElement)) return;
      if (!getDockviewApi()?.activePanel?.id.startsWith('board-')) return;
      const mod = isMac ? e.metaKey : e.ctrlKey, k = e.key.toLowerCase();
      const store = boardEditStore, sel = boardStore.selection.partIndex;
      let act: (() => void) | null = null;
      if (k === 'escape') { if (!store.cancel()) return; act = () => undefined; }
      else if (e.altKey || (isMac ? e.ctrlKey : e.metaKey)) return;
      else if (mod) {
        if (k === 'z') act = () => { if (e.shiftKey) store.redo(); else store.undo(); };
        else if (k === 'y') act = () => { store.redo(); };
        else if (k === 'd' && sel != null) act = () => store.duplicate(sel);
      } else if (k === 'r') {
        const by = e.shiftKey ? -store.step : store.step;
        if (store.tool === 'place') act = () => store.turnDraft(by);
        else if (sel != null) act = () => store.turnOnScreen(sel, by);
      } else if (k === 'p') act = e.shiftKey ? () => store.menuAtPointer() : () => store.setTool('place');
      else if (e.shiftKey) return;
      else if (k === 'm' && sel != null) act = () => store.pickUp(sel);
      else if (k === 'f' && sel != null) act = () => store.flip(sel);
      else if ((k === 'delete' || k === 'backspace') && sel != null) act = () => store.remove(sel);
      if (!act) return;
      e.preventDefault();
      e.stopPropagation();
      // A held key is one decision, not thirty log entries.
      if (!e.repeat || (mod && (k === 'z' || k === 'y'))) run(t, act);
    };
    // Capture: ahead of the app's own shortcuts, and only for the keys taken.
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [t]);
}

export function BoardEditLayer() {
  useSyncExternalStore(subscribe, snap);
  useEditKeys();
  return boardEditStore.active ? <EditMenu /> : null;
}

/** On the board itself: editing is on, and what the next click does. */
export function EditModeChip({ tabId }: { tabId: number }) {
  const t = useT();
  useSyncExternalStore(subscribe, snap);
  if (!boardEditStore.active || boardStore.activeTabId !== tabId) return null;
  const { tool, draft, carry } = boardEditStore;
  const what = tool === 'place'
    ? t('edit.chip.place', 'Click to place {name} · {what} · {angle}°', { name: draft.name, what: draft.copy ? t('edit.chip.copy', 'copy of {part}', { part: draft.copy.of }) : presetById(draft.presetId)?.label ?? t('edit.place.custom', 'Custom'), angle: Math.round(draft.rotation * 10) / 10 })
    : tool === 'carry' ? t('edit.chip.carry', 'Click to put {part} down', { part: boardStore.getTab(tabId)?.board?.parts[carry?.partIndex ?? -1]?.name ?? '' })
    : tool === 'move' ? t('edit.chip.move', 'Drag a part to move it')
    : t('edit.chip.on', 'Editing · right-click for actions');
  return (
    <div className="edit-chip" data-testid="edit-chip" data-tool={tool}>
      <IconPencil size={13} />
      <span>{what}</span>
      <button type="button" data-testid="edit-chip-close" title={tool === 'select' ? t('edit.chip.leave', 'Leave the editor') : t('edit.chip.stop', 'Stop (Esc)')}
        aria-label={tool === 'select' ? t('edit.chip.leave', 'Leave the editor') : t('edit.chip.stop', 'Stop (Esc)')}
        onClick={() => { if (tool === 'select') leaveEditMode(); else boardEditStore.cancel(); }}><IconX size={13} /></button>
    </div>
  );
}
