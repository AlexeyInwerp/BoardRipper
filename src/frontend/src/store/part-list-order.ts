/**
 * Sorting and grouping for the board sidebar's component list (Search tab).
 *
 * Pure and store-free so it can be unit-tested; `SearchTab` in
 * `components/BoardSidebar.tsx` is the only consumer. The persisted choice
 * lives in localStorage (a per-viewer convenience — losing it only resets
 * the list to reference order).
 *
 * Taken from IvanLev/BoardRipper (claude/altium-component-comment-wvcq27,
 * 35a140bf / 61de44b7) with the labels moved to `msg()` and the part-number
 * key reading `meta.serial`, the project's one part-number field.
 */

import type { Part } from '../parsers/types';
import { msg, type MessageRef } from '../i18n';

export type PartSortKey = 'ref' | 'value' | 'partNumber' | 'package' | 'pins';
export type PartGroupKey = 'none' | 'value' | 'partNumber' | 'package' | 'prefix' | 'side';

export const PART_SORT_KEYS: readonly PartSortKey[] = ['ref', 'value', 'partNumber', 'package', 'pins'];
export const PART_GROUP_KEYS: readonly PartGroupKey[] = ['none', 'value', 'partNumber', 'package', 'prefix', 'side'];

export const PART_SORT_LABELS: Record<PartSortKey, MessageRef> = {
  ref: /* i18n: sort order of a component list: by reference designator (R1, C2…) */ msg('sidebar.search.sort.ref', 'Reference'),
  value: msg('sidebar.search.sort.value', 'Value'),
  partNumber: msg('sidebar.search.sort.partNumber', 'Part number'),
  package: msg('sidebar.search.sort.package', 'Package'),
  pins: msg('sidebar.search.sort.pins', 'Pin count'),
};

export const PART_GROUP_LABELS: Record<PartGroupKey, MessageRef> = {
  none: msg('sidebar.search.group.none', 'No grouping'),
  value: msg('sidebar.search.group.value', 'Value'),
  partNumber: msg('sidebar.search.group.partNumber', 'Part number'),
  package: msg('sidebar.search.group.package', 'Package'),
  prefix: /* i18n: group components by the letters of their reference (R = resistors, C = capacitors, U = ICs) */ msg('sidebar.search.group.prefix', 'Type (R, C, U…)'),
  side: msg('sidebar.search.group.side', 'Side'),
};

/** Label of the group that collects parts without the grouped field. */
export const NO_VALUE_GROUP: Record<Exclude<PartGroupKey, 'none'>, MessageRef> = {
  value: msg('sidebar.search.group.noValue', 'No value'),
  partNumber: msg('sidebar.search.group.noPartNumber', 'No part number'),
  package: msg('sidebar.search.group.noPackage', 'No package'),
  prefix: msg('sidebar.search.group.other', 'Other'),
  side: msg('sidebar.search.group.other', 'Other'),
};

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });

/** Natural, case-insensitive compare: R2 < R10, c1 = C1. */
export function naturalCompare(a: string, b: string): number {
  return collator.compare(a, b);
}

/** Reference-designator prefix: the leading letters (`R12` → `R`, `TP3` →
 *  `TP`, `U2_A` → `U`). Empty when the name does not start with a letter. */
export function refPrefix(name: string): string {
  const m = /^[A-Za-z]+/.exec(name.trim());
  return m ? m[0].toUpperCase() : '';
}

type FieldKey = Exclude<PartGroupKey, 'none'> | Exclude<PartSortKey, 'ref' | 'pins'>;

/** The text a part has for `key`; '' when it has none. */
export function partField(p: Part, key: FieldKey): string {
  switch (key) {
    case 'value': return p.meta?.value?.trim() ?? '';
    case 'partNumber': return p.meta?.serial?.trim() ?? '';
    case 'package': return p.meta?.package?.trim() ?? '';
    case 'prefix': return refPrefix(p.name);
    case 'side': return p.side;
  }
}

/** Compare two parts by `key`. Parts missing the field sort after the rest;
 *  ties fall back to the reference so the order is total and stable. */
export function comparePartsBy(key: PartSortKey): (a: Part, b: Part) => number {
  return (a, b) => {
    let c = 0;
    if (key === 'pins') {
      c = b.pins.length - a.pins.length; // most pins first — the big parts lead
    } else if (key !== 'ref') {
      const av = partField(a, key), bv = partField(b, key);
      if (!av !== !bv) return av ? -1 : 1;
      c = naturalCompare(av, bv);
    }
    return c !== 0 ? c : naturalCompare(a.name, b.name);
  };
}

export function sortParts(parts: readonly Part[], key: PartSortKey): Part[] {
  return [...parts].sort(comparePartsBy(key));
}

export interface PartGroup {
  /** Stable identity (the field value, upper-cased; '' for the no-value group). */
  key: string;
  /** What the header shows; '' for the no-value group (the caller names it). */
  label: string;
  /** The package every member shares, when grouping by something else and
   *  all members agree on one; the header shows it beside the title. */
  sharedPackage?: string;
  parts: Part[];
}

/**
 * Split parts into groups by `group`, each group sorted by `sort`. Groups are
 * in natural order of their label; the group of parts without the field
 * comes last. Values compare case-insensitively for grouping (`10k` and
 * `10K` are one group, labelled as first seen).
 */
export function groupParts(parts: readonly Part[], group: Exclude<PartGroupKey, 'none'>, sort: PartSortKey): PartGroup[] {
  const byKey = new Map<string, PartGroup>();
  for (const p of parts) {
    const raw = partField(p, group);
    const k = raw.toUpperCase();
    let g = byKey.get(k);
    if (!g) {
      g = { key: k, label: raw, parts: [] };
      byKey.set(k, g);
    }
    g.parts.push(p);
  }
  const cmp = comparePartsBy(sort);
  const groups = [...byKey.values()];
  for (const g of groups) {
    g.parts.sort(cmp);
    if (group !== 'package') {
      const pkgs = new Set(g.parts.map(p => partField(p, 'package')));
      if (pkgs.size === 1) {
        const only = [...pkgs][0];
        if (only) g.sharedPackage = only;
      }
    }
  }
  groups.sort((a, b) => {
    if (!a.key !== !b.key) return a.key ? -1 : 1;
    return naturalCompare(a.label, b.label);
  });
  return groups;
}

export interface PartListOrder { sort: PartSortKey; group: PartGroupKey }

const SORT_STORAGE = 'boardripper-part-list-sort';
const GROUP_STORAGE = 'boardripper-part-list-group';

export function loadPartListOrder(): PartListOrder {
  let sort: PartSortKey = 'ref';
  let group: PartGroupKey = 'none';
  try {
    const s = localStorage.getItem(SORT_STORAGE);
    if (s && (PART_SORT_KEYS as readonly string[]).includes(s)) sort = s as PartSortKey;
    const g = localStorage.getItem(GROUP_STORAGE);
    if (g && (PART_GROUP_KEYS as readonly string[]).includes(g)) group = g as PartGroupKey;
  } catch { /* storage unavailable — defaults */ }
  return { sort, group };
}

export function savePartListOrder(order: PartListOrder): void {
  try {
    localStorage.setItem(SORT_STORAGE, order.sort);
    localStorage.setItem(GROUP_STORAGE, order.group);
  } catch { /* storage unavailable — choice lasts for the session */ }
}
