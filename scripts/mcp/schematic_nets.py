#!/usr/bin/env python3
"""Name a board's nets from its schematic PDF by matching the two netlists.

    node scripts/mcp/pdf-geometry.mjs schematic.pdf 5 31 /tmp/geo       # once
    python3 scripts/mcp/br_mcp.py netlist > /tmp/parts.json             # board as it is now
    python3 scripts/mcp/schematic_nets.py --geometry /tmp/geo --parts /tmp/parts.json \\
        --out /tmp/ops.json --report /tmp/nets.tsv
    python3 scripts/mcp/br_mcp.py batch /tmp/ops.json                   # apply (undoable)

The board's parts need their refdes (they are what the two sides have in
common); net names on the board are not used, so a wrong one is found, not
repeated.

How it works
  1. schematic_page.py reads every page: which pin of which part sits on which
     drawn wire, and which label the wire carries. Wires with the same label
     are one net across pages.
  2. The drawing's nets are matched to the board's nets. IC and connector pins
     vote by pin number; then two-pin parts vote once one of their ends is
     known, again and again until nothing changes. A pair counts only when each
     side is the other's best.
  3. A matched net takes its printed label. With --derive, nets without a label
     are named after what they are (see below), marked in the report as derived:
     they are not in the drawing.

Derived names (--derive)
  <rail>_PHASE           switching side of the coil that makes <rail>
  <rail>_L               behind a coil that only filters <rail>
  <net>_R, _C, _L        other side of a small series resistor, a coupling
                         capacitor, a bead or choke
  <net>_SNUB             between the snubber resistor and its capacitor
  <REF>_<PIN>            the pin function of the smallest IC on the net

Before believing it
  --check lists what the drawing contradicts: named nets with another label, a
  label that landed on several board nets (often one net the board file broke
  in two: --join writes those as merges, look at them first), and parts whose
  pin numbers fit much better when counted another way. Some board files number
  a QFN backwards or swap a BGA's rows and columns; put the reading that is
  right into the corrections file and run again.

Corrections (--corrections FILE, JSON, every key optional)
  {"labels":  {"MI_IRQ": "/HDMI_IRQ", "CUT_OFF_LA": null},    one signal, two spellings; null = ignore
   "ignore":  {"16": "NAND_CH"},                              page: regex of labels to leave out (copied sheets)
   "pins":    {"IC4001 PIN_ALE_CH4": "S50_NAND_CH4_ALE"},     label a wire by part and pin name
   "numbers": {"IC7301": "reversed+0/56"},                    how this part's pins are counted in the board file
   "nets":    {"Net1607": "5V_MAIN_VIN"}}                     names given by hand; they win
"""
from __future__ import annotations

import argparse
import collections
import glob
import json
import os
import re
import sys
from multiprocessing import Pool

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import schematic_page as sp  # noqa: E402

C = collections.Counter
DD = collections.defaultdict
GROUND_LABELS = {'GND', 'AGND', 'PGND', 'DGND', 'SGND', 'VSS'}
CHIP = re.compile(r'^(IC|CN|U|J|P[QU])\d')            # pins are told apart by number
ROWS = 'ABCDEFGHJKLMNPRTUVWY'                         # BGA row letters


# ── reading ──────────────────────────────────────────────────────────────

def _read(job):
    path, ref = job
    if ref:
        sp.set_ref_pattern(ref)
    return sp.Page(json.load(open(path)))


def load_pages(folder, wanted=None, ref=None):
    num = lambda f: int(re.findall(r'\d+', os.path.basename(f))[0])
    files = sorted(glob.glob(os.path.join(folder, 'page-*.json')), key=num)
    files = [f for f in files if not wanted or num(f) in wanted]
    with Pool(min(6, os.cpu_count() or 1)) as pool:
        return pool.map(_read, [(f, ref) for f in files], chunksize=1)


class Board:
    """The board's netlist: parts from board_netlist, [[refdes, side, value, [[pin, net], ...]], ...]"""

    def __init__(self, parts, ground='GND'):
        self.ground = ground
        self.pins = {p[0]: {str(n): net or '' for n, net in p[3]} for p in parts}
        self.value = {p[0]: p[2] or '' for p in parts}
        self.nets = DD(list)
        for p in parts:
            for n, net in p[3]:
                if net:
                    self.nets[net].append((p[0], str(n)))

    def seen_as(self, numbers):
        """pin tables under the drawing's own numbers, {refdes: function drawing -> file}"""
        out = dict(self.pins)
        for r, fn in numbers.items():
            if r in self.pins:
                b = self.pins[r]
                out[r] = {n: b[fn(n)] for n in b if fn(n) in b}
        return out


# ── pin numbers counted another way ──────────────────────────────────────

def row_number(s):
    n = 0
    for c in s:
        n = n * len(ROWS) + ROWS.index(c) + 1
    return n


def row_name(n):
    s = ''
    while n:
        n -= 1
        s = ROWS[n % len(ROWS)] + s
        n //= len(ROWS)
    return s


def numberings(nums):
    """(name, function: number in the drawing -> number in the board file) for every way to count"""
    yield 'same', lambda n: n
    ints = {int(n) for n in nums if n.isdigit()}
    if len(ints) > len(nums) * .8:
        top = 0
        while top + 1 in ints:
            top += 1
        # the pads after the last pin (thermal pad, shield) may be counted too
        for N in [top] + [top - i for i in (1, 2, 3, 4) if top - i >= 4]:
            for o in range(N):
                inside = lambda n, N=N: n.isdigit() and 1 <= int(n) <= N
                if o:
                    yield f'turned+{o}/{N}', lambda n, o=o, N=N, ok=inside: str((int(n) - 1 + o) % N + 1) if ok(n) else None
                yield f'reversed+{o}/{N}', lambda n, o=o, N=N, ok=inside: str((N - int(n) + o) % N + 1) if ok(n) else None
        return
    ball = re.compile(rf'^([{ROWS}]+)(\d+)$')
    balls = [m for m in map(ball.match, nums) if m]
    if not balls:
        return
    rows, cols = max(row_number(m[1]) for m in balls), max(int(m[2]) for m in balls)

    def turn(n, swap, fr, fc):
        m = ball.match(n)
        if not m:
            return None
        r, c = row_number(m[1]), int(m[2])
        if swap:
            r, c = c, r
        r, c = rows + 1 - r if fr else r, cols + 1 - c if fc else c
        return row_name(r) + str(c) if r > 0 and c > 0 else None
    for swap in (0, 1):
        for fr in (0, 1):
            for fc in (0, 1):
                if swap or fr or fc:
                    yield (f'{"swapped" if swap else "balls"}{" rows" * fr}{" columns" * fc}',
                           lambda n, a=(swap, fr, fc): turn(n, *a))


def numbering(nums, name):
    return next((fn for n, fn in numberings(list(nums)) if n == name), None)


def fit(known, pins, m, ground, board_ground, fn):
    """how well pins counted by fn agree with the matched nets; known = [(number, drawing net)]"""
    score = seen = 0
    by_net, by_board = DD(C), DD(C)
    for n, a in known:
        b = fn(n)
        if b is None or b not in pins:
            continue
        seen += 1
        net = pins[b]
        if not net:
            continue
        if (a == ground) != (net == board_ground):
            score -= 1
        elif a == ground:
            score += .5
        else:
            by_net[a][net] += 1
            by_board[net][a] += 1
            if a in m:
                score += 1 if m[a] == net else -1
    for t in (by_net, by_board):
        for c in t.values():
            top, n = c.most_common(1)[0][1], sum(c.values())
            score += .5 * (top - 1) - .5 * (n - top)
    return score, seen


# ── the drawing's netlist ────────────────────────────────────────────────

class Schematic:
    """pins  {refdes: [(pin number or None, net, page)]}
       nets  {net: [(refdes, pin number)]}
       labels {net: Counter}; pin_name {(refdes, number) or (refdes, None, net): name}"""

    def __init__(self, pages, pins, ground, corr):
        self.pins, self.nets, self.labels = DD(list), DD(list), DD(C)
        self.kind, self.pin_name, self.attr, self.sides = {}, {}, {}, []
        par = {}

        def f(a):
            par.setdefault(a, a)
            while par[a] != a:
                par[a] = par[par[a]]
                a = par[a]
            return a

        alias, ignore, by_pin = corr.get('labels', {}), corr.get('ignore', {}), corr.get('pins', {})
        by_label = DD(list)
        for pg in pages:
            skip = ignore.get(str(pg.no))
            for wire, ls in pg.lab.items():
                for l, how in ls.items():
                    if skip and re.search(skip, l):
                        continue
                    l = alias.get(l, l)
                    if l:
                        by_label['GND' if l in GROUND_LABELS else l].append(((pg.no, wire), how))
            for sd in pg.sides:
                for pos, wire in sd['stubs'].items():
                    l = by_pin.get(f"{sd['own']} {sd['names'].get(pos)}")
                    if l:
                        by_label[l].append(((pg.no, wire), 'port'))
        for v in by_label.values():
            for a, _ in v[1:]:
                par[f(a)] = f(v[0][0])
        # a resistor, bead or fuse whose two pads are one net on the board joins its wires
        for pg in pages:
            for r, v in pg.parts.items():
                b = pins.get(r)
                if b and len(b) == 2 and len(set(b.values())) == 1 and re.match('[RLF]', r):
                    for x in v:
                        w = [c for _, c in x['pins'] if c is not None]
                        if len(w) == 2:
                            par[f((pg.no, w[0]))] = f((pg.no, w[1]))
        self.find = f
        for l, v in by_label.items():
            for a, how in v:
                self.labels[f(a)][l] += 3 if how == 'port' else 1
        self.ground = f(by_label['GND'][0][0]) if by_label.get('GND') else None
        for pg in pages:
            for r, a in pg.attr.items():
                if len(a) > len(self.attr.get(r, ())):
                    self.attr[r] = a
            for r, v in pg.parts.items():
                for x in v:
                    self.kind.setdefault(r, x['kind'])
                    for _, w in x['pins']:
                        if w is not None:
                            self.pins[r].append(('1' if x['kind'] == 'CL' else None, f((pg.no, w)), pg.no))
            for r, ws in pg.trans:
                self.kind.setdefault(r, 'Q')
                self.pins[r] += [(None, f((pg.no, w)), pg.no) for w in ws]
            for sd in pg.sides:
                self._side(pg.no, sd, pins.get(sd['own'], {}), ground)
        for r, v in self.pins.items():
            for n, a, _ in v:
                self.nets[a].append((r, n))

    def _side(self, page, sd, board, ground):
        """a pin number is printed above, below or inside its stub: take the reading that fits the board"""
        r = sd['own']
        net = {p: self.find((page, w)) for p, w in sd['stubs'].items()}
        most = max(len(c) for c in sd['cand'].values())
        best = None
        for cand in sd['cand'].values():
            if len(cand) < .8 * most:
                continue
            dup = C(cand.values())
            m = {p: n for p, n in cand.items() if dup[n] == 1}
            # names like GPIO_12 repeat the number
            same = lambda p, n: re.search('_' + re.escape(n) + '$', sd['names'].get(p, ''))
            told = sum(1 for p, n in m.items() if same(p, n))
            else_ = sum(1 for p, n in m.items() if not same(p, n) and re.search(r'_[A-Z]{1,2}\d{1,2}$', sd['names'].get(p, '')))
            ks = [(board[m[p]], net[p]) for p in m if m[p] in board]
            agree = sum((1 if (a == self.ground) == (b == ground) else -1) * (2 if a == self.ground or b == ground else .2) for b, a in ks)
            for i, (b, a) in enumerate(ks):
                for b2, a2 in ks[:i]:
                    if a == a2 or b == b2:
                        agree += .5 if (a == a2) == (b == b2) else -.5
            score = len(m) * 2 + told * 3 - else_ * 3 + agree
            if best is None or score > best[0]:
                best = (score, m)
        self.kind.setdefault(r, 'IC')
        for p, a in net.items():
            n, name = best[1].get(p), sd['names'].get(p)
            self.pins[r].append((n, a, page))
            if n and name:
                self.pin_name[r, n] = name
            elif name:
                self.pin_name.setdefault((r, None, a), name)

    def name_of(self, r, n, a):
        return self.pin_name.get((r, n)) if n else self.pin_name.get((r, None, a))


# ── matching ─────────────────────────────────────────────────────────────

def match(s, pins, ground, skip=()):
    """({drawing net: board net}, all votes, two-pin parts, numbered pins)"""
    two, numbered = [], []
    for r, sch in s.pins.items():
        if r not in pins or r in skip:
            continue
        b = pins[r]
        if s.kind[r] == 'IC' or CHIP.match(r):
            numbered += [(r, n, a, b[n]) for n, a, _ in sch if n and n in b]
        elif len(b) == 2 and len(sch) == 2 and sch[0][1] != sch[1][1]:
            two.append((r, [x[1] for x in sch], list(b.values())))
    base = DD(C)
    for _, _, a, b in numbered:
        base[a][b] += 1
    if s.ground is not None:
        base[s.ground][ground] += 1e6
    m = {}
    for _ in range(40):
        v = DD(C)
        for a, c in base.items():
            v[a].update(c)
        for _, (a, b), (x, y) in two:
            ma, mb = m.get(a), m.get(b)
            pts = lambda known, net: 0 if known is None else 1 if known == net else -.5
            straight, turned = pts(ma, x) + pts(mb, y), pts(ma, y) + pts(mb, x)
            if straight == turned:
                continue
            p, q = (x, y) if straight > turned else (y, x)
            v[a][p] += 1
            v[b][q] += 1
        back = DD(C)
        for a, c in v.items():
            for b, w in c.items():
                back[b][a] += w
        new = {}
        for a, c in v.items():
            top = c.most_common(2)
            b, w = top[0]
            if len(top) > 1 and top[1][1] == w or (a == s.ground) != (b == ground):
                continue
            i = back[b].most_common(2)
            if i[0][0] == a and not (len(i) > 1 and i[1][1] == i[0][1]):
                new[a] = b
        if new == m:
            break
        m = new
    return m, v, two, numbered


def odd_numbers(s, board, pins, m, exclude, given):
    """parts whose pins agree with the drawing much better when counted another way"""
    out = []
    for r in sorted(s.pins):
        if r not in board.pins or r in exclude or r in given or not (CHIP.match(r) or s.kind[r] == 'IC'):
            continue
        known = list({(n, a) for n, a, _ in s.pins[r] if n})
        if len(known) < 6:
            continue
        # judged by the rest of the board, not by this part's own votes
        rest = match(s, pins, board.ground, {r})[0] if len(known) < 60 else m
        got = [(*fit(known, board.pins[r], rest, s.ground, board.ground, fn), name) for name, fn in numberings(list(board.pins[r]))]
        same = got[0]
        got.sort(key=lambda x: -x[0])
        if got[0][2] != 'same' and got[0][0] >= same[0] + 4 and same[0] < .3 * len(known):
            out.append((r, len(known), same[0], [(x[2], x[0]) for x in got[:3]]))
    return out


# ── names ────────────────────────────────────────────────────────────────

RAIL = re.compile(r'^[+-]?\d[\d.]*V(\d+)?(_(?!.*_PHASE\d?$).*)?$')
SWITCH = re.compile(r'^(SW|LX|LX\d|VSW|PHASE|PH)(_?\d+)?$')
NO_FUNCTION = re.compile(r'^(NC|N\.C\.|NU|[APCDS]?GND.*|VSS.*|DAP|EP|EPAD|TP|EX.*PAD|)$')
SI = {'': 1, 'K': 1e3, 'M': 1e6}
FARAD = {'P': 1e-12, 'N': 1e-9, 'U': 1e-6, 'M': 1e-6}        # Sony writes µF as MF


def pin_function(q):
    """'PIN_ALE_CH4' -> 'ALE_CH4', 'R/B#' -> 'RB', 'ISO_IO/RST#' stays one name"""
    q = re.sub(r'^PIN_', '', re.sub(r'\(.*?\)', '', q.split('/')[0] if len(q) > 14 and '/' in q else q)).upper()
    q = q.replace('R/B', 'RB').lstrip('/').replace('/', '_')
    return re.sub(r'[^A-Z0-9_.\-]', '', q).strip('_')


class Names:
    def __init__(self, s, board, m, votes, given):
        self.s, self.b, self.back = s, board, {b: a for a, b in m.items()}
        self.name, self.kind, self.why = {}, {}, {}
        self.split = {}                         # label -> board nets it landed on
        claims = DD(C)
        for a, c in votes.items():
            if a in s.labels and a != s.ground:
                l = s.labels[a].most_common(1)[0][0]
                for b, w in c.items():
                    if b and b != board.ground:
                        claims[b][l] += w
        holders = DD(list)
        for b, c in claims.items():
            l, w = c.most_common(1)[0]
            if w >= .6 * sum(c.values()):
                holders[l].append((w, b))
        for l, bs in holders.items():
            # a net that already has the name keeps it, else the matched one, else the most votes
            bs.sort(key=lambda x: (x[1] != l, self.back.get(x[1]) is None, -x[0], x[1]))
            if len(bs) > 1:
                self.split[l] = [(b, w) for w, b in bs]
            self.put(bs[0][1], l, 'printed', 'label in the drawing')
        self.rest = {b for bs in self.split.values() for b, _ in bs[1:]}      # reported, never given a name of their own
        for b, n in given.items():
            if b in board.nets:
                self.name[b], self.kind[b], self.why[b] = n, 'given', 'corrections file'

    def put(self, b, n, kind, why):
        if b in self.name or n in self.name.values():
            return False
        self.name[b], self.kind[b], self.why[b] = n, kind, why
        return True

    def free(self):
        return [b for b in sorted(self.b.nets, key=lambda b: (-len(self.b.nets[b]), b))
                if b != self.b.ground and b not in self.name and b not in self.rest and b in self.back]

    def ohm(self, r):
        # the drawn value sits two lines under the refdes; beside it only where there is no room
        drawn = self.s.attr.get(r, ())
        for t in [self.b.value[r]] + [t for d, t in drawn if 1.5 <= d < 5] + [t for d, t in drawn if d < 1.5]:
            x = re.search(r'(?:CHIP\s+|^)([\d.]+)\s*([KkM]?)(?:Ω|R|OHM|\b|\()', t or '')
            if x and re.search(r'\d', x[1]) and t not in ('0402', '0603', '1005', '1608', '2012', '3216'):
                return float(x[1].strip('.')) * SI[x[2].upper()]

    def farad(self, r):
        for t in [self.b.value[r]] + [t for _, t in self.s.attr.get(r, ())]:
            x = re.search(r'([\d.]+)\s*([PNUM])F?\b', (t or '').upper().replace('µ', 'U'))
            if x and re.search(r'\d', x[1]):
                return float(x[1].strip('.')) * FARAD[x[2]]

    def derive(self):
        pins = self.b.pins
        self.links = DD(list)
        for r, p in pins.items():
            ends = list(p.values())
            if len(p) == 2 and re.match(r'(R|C|FB|L|F|P[RCL])\d', r) and ends[0] != ends[1] and all(ends):
                self.links[ends[0]].append((r, ends[1]))
                self.links[ends[1]].append((r, ends[0]))
        self.coils()
        self.snubbers()
        self.chokes()
        while self.series({'printed', 'given'}):
            pass
        self.functions()
        while self.series(None):
            pass

    def switches(self, b):
        """an IC's switching pin is on this net, or a transistor and no capacitor to ground (an input has one)"""
        a = self.back.get(b)
        if a is not None and any(SWITCH.match(self.s.name_of(r, n, a) or '') for r, n in self.s.nets[a]):
            return True
        return (any(re.match(r'P?Q\d', r) for r, _ in self.b.nets[b])
                and not any(sp.prefix(r) in ('C', 'PC') and o == self.b.ground for r, o in self.links[b]))

    def coils(self):
        out = DD(list)
        for r in sorted(self.b.pins):
            ends = list(dict.fromkeys(self.b.pins[r].values()))
            if not re.match(r'P?L\d', r) or len(self.b.pins[r]) != 2 or len(ends) != 2:
                continue
            for u, o in (ends, ends[::-1]):
                if u and u not in self.name and RAIL.match(self.name.get(o, '')):
                    out[self.name[o], self.switches(u)].append((u, r))
        for (rail, switch), v in out.items():
            nets = list(dict.fromkeys(u for u, _ in v))
            for i, u in enumerate(nets):
                coils = '/'.join(r for x, r in v if x == u)
                self.put(u, f"{rail}_{'PHASE' if switch else 'L'}{i + 1 if len(nets) > 1 else ''}", 'derived',
                         f'switching side of {coils}' if switch else f'other side of {coils} from {rail}')

    def chokes(self):
        for r, p in self.b.pins.items():        # common mode choke: pads 1-4 and 2-3 are its two lines
            if re.match(r'(FL|L)\d', r) and set(p) == {'1', '2', '3', '4'} and len(set(p.values())) == 4:
                for x, y in ((p['1'], p['4']), (p['2'], p['3'])):
                    for u, o in ((x, y), (y, x)):
                        if u and self.kind.get(o) == 'printed':
                            self.put(u, self.name[o] + '_L', 'derived', f'other side of choke {r} from {self.name[o]}')

    def series(self, only):
        """a signal that goes on through one small series part"""
        found = []
        for b in self.free():
            c = []
            for r, o in self.links[b]:
                if o not in self.name or o == self.b.ground or RAIL.match(self.name[o]) or only and self.kind[o] not in only:
                    continue
                t = {'FB': 'L', 'PL': 'L', 'PR': 'R', 'PC': 'C'}.get(sp.prefix(r), r[0])
                if t == 'R' and (self.ohm(r) is None or self.ohm(r) > 100):
                    continue
                if t == 'C':                    # coupling: ≥ 50 nF in a pair's line, and little else on the net
                    n = [x for x, _ in self.b.nets[b] if not re.match(r'(CL|JL|TP|CN|N|D|L|J)\d', x)]
                    if (self.farad(r) or 0) < 5e-8 or len(n) > 3 or not re.search(r'(P|N|M|\+|-)$', self.name[o]):
                        continue
                c.append((r, o, t))
            if len({o for _, o, _ in c}) == 1:
                found.append((b, *c[0]))
        return sum(self.put(b, f'{self.name[o]}_{t}', 'derived', f'other side of {r} from {self.name[o]}') for b, r, o, t in found)

    def functions(self):
        size = {r: len(p) for r, p in self.b.pins.items()}
        for b in self.free():
            on = []
            for r, n in self.s.nets[self.back[b]]:
                q = pin_function(self.s.name_of(r, n, self.back[b]) or '')
                if CHIP.match(r) and not NO_FUNCTION.match(q):
                    on.append((r, n, q))
            # an IC before a connector, a control pin before a supply, the smaller part before the SoC
            on.sort(key=lambda x: (not re.match(r'(IC|U|PU)\d', x[0]), not re.match(r'V?FB$|DRVH|DRVL|VREF', x[2]), size.get(x[0], 0), x[0], len(x[2]), x[2]))
            why = 'pin ' + ', '.join(f'{r} {q}' for r, _, q in on[:3])
            for r, n, q in on:
                if self.put(b, f'{r}_{q}', 'derived', why) or n and self.put(b, f'{r}_{q}_{n}', 'derived', why):
                    break

    def snubbers(self):
        for b in self.free():
            l = self.links[b]
            if len(l) == 2 and {r[0] for r, _ in l} == {'R', 'C'} and self.b.ground in {o for r, o in l if r[0] == 'C'}:
                o = next(o for r, o in l if r[0] == 'R')
                if o in self.name and self.switches(o):
                    self.put(b, self.name[o] + '_SNUB', 'derived', f'snubber {l[0][0]}/{l[1][0]} on {self.name[o]}')


def in_order(want, taken):
    """renames that never meet a name still in use; a ring goes through a spare name"""
    now, holder, steps = {b: b for b in taken}, {b: b for b in taken}, []
    todo = {b for b, n in want.items() if b != n}
    stuck = [n for n in want.values() if n in holder and n not in want]
    if stuck or len(set(want.values())) != len(want):
        raise ValueError(f'two nets would end up with one name: {stuck[:5]}')
    while todo:
        ready = sorted(b for b in todo if want[b] not in holder)
        for b in ready or [min(todo)]:
            to = want[b] if ready else now[b] + '_TMP'
            if to in holder:
                continue
            steps.append((now[b], to))
            del holder[now[b]]
            now[b], holder[to] = to, b
            if ready:
                todo.discard(b)
    return steps


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--geometry', required=True, help='folder of page-<n>.json from pdf-geometry.mjs')
    ap.add_argument('--parts', help='board_netlist parts (br_mcp.py netlist); default: ask the MCP server')
    ap.add_argument('--pages', help='page range to use, e.g. 6-28 (default: all files)')
    ap.add_argument('--refdes', help=r'regex of a refdes in the drawing, e.g. "[A-Z]{1,2}\d{4}"')
    ap.add_argument('--corrections', help='JSON, see above')
    ap.add_argument('--exclude', default='', help='comma-separated refdes whose pin numbers are not trusted')
    ap.add_argument('--ground', default='GND', help="the board's ground net")
    ap.add_argument('--derive', action='store_true', help='also name nets the drawing gives no label')
    ap.add_argument('--keep', help='regex: nets on the board that are never renamed')
    ap.add_argument('--join', action='store_true', help='write one label on several board nets as merges')
    ap.add_argument('--out', default='ops.json', help='edit_batch ops to apply')
    ap.add_argument('--report', help='TSV of every name with where it comes from')
    ap.add_argument('--check', action='store_true', help='list what the drawing contradicts')
    a = ap.parse_args()

    if a.parts:
        parts = json.load(open(a.parts))
    else:
        from br_mcp import Client
        parts = Client().netlist()
    lo, _, hi = (a.pages or '').partition('-')
    pages = load_pages(a.geometry, range(int(lo), int(hi or lo) + 1) if lo else None, a.refdes)
    corr = json.load(open(a.corrections)) if a.corrections else {}
    exclude = {x for x in a.exclude.split(',') if x}
    board = Board(parts, a.ground)
    numbers = {}
    for r, n in corr.get('numbers', {}).items():
        numbers[r] = numbering(board.pins.get(r, ()), n)
        if numbers[r] is None:
            sys.exit(f'corrections: {r} has no numbering {n!r} on this board')
    pins = board.seen_as(numbers)
    s = Schematic(pages, pins, a.ground, corr)
    if s.ground is None:
        print('no ground label found in the drawing: two-pin parts will say little')
    m, votes, two, numbered = match(s, pins, a.ground, exclude)
    names = Names(s, board, m, votes, corr.get('nets', {}))
    if a.derive:
        names.derive()

    want = {b: n for b, n in names.name.items() if not (a.keep and re.search(a.keep, b))}
    joins = [(b, l) for l, bs in names.split.items() for b, _ in bs[1:] if b not in want] if a.join else []
    # a name still held by a net that gets none would block the net it belongs to
    given = set(want.values())
    for b in list(board.nets):
        if b in given and b not in want:
            want[b] = f'{b}_OLD'
    ops = [{'op': 'renameNet', 'from': x, 'to': y} for x, y in in_order(want, board.nets)]
    # a derived name is ours, not the drawing's: the board and the saved file say so
    ours = {n: names.why[b] for b, n in want.items() if names.kind.get(b) == 'derived'}
    ops += [{'op': 'markNet', 'net': n, 'suggested': w} for n, w in ours.items()]
    ops += [{'op': 'renameNet', 'from': want.get(b, b), 'to': l, 'merge': True} for b, l in joins]
    json.dump(ops, open(a.out, 'w'), indent=1, ensure_ascii=False)

    on_both = [r for r in s.pins if r in board.pins]
    print(f'{len(pages)} pages: {len(s.pins)} parts, {len(on_both)} of them on the board; {len(s.nets)} drawn nets, {len(s.labels)} with a label')
    print(f'{len(m)} nets matched, {dict(C(names.kind.values()))} of {len(board.nets)} board nets named, {len(want)} renames, {len(ours)} marked as suggestions → {a.out}')
    if a.report:
        with open(a.report, 'w') as fh:
            fh.write('net\tname\tkind\twhy\tpins\ton\n')
            for b in sorted(board.nets):
                on = ' '.join(f'{r}.{n}' for r, n in board.nets[b][:8])
                fh.write('\t'.join((b, names.name.get(b, ''), names.kind.get(b, ''), names.why.get(b, ''), str(len(board.nets[b])), on)) + '\n')
    if a.check:
        bad = [(r, n, x, y) for r, n, x, y in numbered if x in m and y and m[x] != y]
        by = C(r for r, *_ in bad)
        print(f'{len(numbered)} numbered pins compared, {len(bad)} disagree:', dict(by.most_common(12)))
        ends = [r for r, x, y in two if x[0] in m and x[1] in m and {m[x[0]], m[x[1]]} != set(y)]
        print(f'{len(two)} two-pin parts compared, {len(ends)} disagree:', ' '.join(ends[:40]))
        unnamed = re.compile(r'^(S?Net\d+|N\d+|)$')
        other = [(b, n) for b, n in names.name.items() if names.kind[b] == 'printed' and b != n and not unnamed.match(b)]
        print(f'{len(other)} named nets the drawing calls something else:')
        for b, n in other:
            print(f'  {b} → {n}')
        print(f'{len(names.split)} labels on several board nets:')
        for l, bs in names.split.items():
            print(f'  {l}:', ', '.join(f'{b} ({w:g} votes)' for b, w in bs))
        print('pin numbers that fit better another way (a score near the pin count is a good fit, a low one is a guess):')
        for r, k, same, top in odd_numbers(s, board, pins, m, exclude, numbers):
            print(f'  {r}: {k} pins, as numbered {same:g},', ', '.join(f'{n} {x:g}' for n, x in top))


if __name__ == '__main__':
    main()
