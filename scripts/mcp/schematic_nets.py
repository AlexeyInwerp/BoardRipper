#!/usr/bin/env python3
"""Propose net names for a board from its schematic PDF's drawing.

    node scripts/mcp/pdf-geometry.mjs schematic.pdf 5 31 /tmp/geo       # once
    python3 scripts/mcp/br_mcp.py netlist > /tmp/parts.json             # board as it is now
    python3 scripts/mcp/schematic_nets.py --geometry /tmp/geo --parts /tmp/parts.json \\
        --out /tmp/ops.json --report /tmp/nets.tsv
    python3 scripts/mcp/br_mcp.py batch /tmp/ops.json                   # apply (undoable)

Run it again after applying: every named net is an anchor for the next round.

How it reads a schematic page
  * Wires are the drawn line segments that are not part of a closed shape.
    Two segments join where their ends meet, and an end that lands on another
    segment's middle joins it only where a junction dot is drawn (pages
    without dots allow every T). Pin stubs touching an IC outline therefore
    do not short the IC's pins together.
  * Labels are words that look like net names, outside every IC outline
    (inside one they are pin names), attached to the wire at either end of the
    word or just under it, or to an off-page connector a few points along the
    word's own line. Words split by the PDF ("D90_NAND_CH1_RE_" + "P") are
    joined first.
  * Two-pin parts: capacitors (two parallel plates) and resistors (a small
    closed rectangle) are found as drawn symbols; their two ends follow the
    wires to labels; the nearest refdes of the right letter names them.
  * IC pins: a pin number sits just above its stub; the stub must touch an IC
    outline, and the owner is the IC refdes at that outline.

How a board net gets a name
  Every observation is a vote "board net N carries label L": an IC pin through
  the board's pin→net map, or a two-pin part whose other end is already known
  (GND, or a net already named on the board) so its orientation is settled.
  A net is renamed when one label clearly wins (≥ 60 % of the votes, or ≥ 5
  votes and 4× the runner-up), with ≥ 2 independent observations, or one
  from an IC pin of a label with an underscore, or one for a voltage rail
  ("3.3V_…"). A label that wins on several nets goes to the strongest only
  when it has 3× the next; one that is already a net name on the board is not
  given out twice. Names are only ever given to nets matching --unnamed.

Board files whose BGA ball names are partly wrong exist (a boardview that
named a SoC's balls by guesswork): leave such a part out with --exclude, and
use --check to list named nets the drawing contradicts.

Tuned on Sony's service-manual schematics (2026-12). Other drawing styles may
need the symbol sizes adjusted (CAP_PLATE, RES_BOX).
"""
from __future__ import annotations

import argparse
import collections
import glob
import json
import math
import os
import re
import sys

CAP_PLATE = (3.0, 5.0)        # plate length, points
CAP_GAP = (1.2, 2.8)          # plate spacing
RES_BOX = ((1.4, 2.6), (3.0, 4.8))   # short side, long side

LABEL = re.compile(r'^(?=.*[A-Z])/?[A-Z0-9][A-Z0-9_./+\-#]{2,}$')
TWO_PIN_REF = re.compile(r'^(R|C|L|FB|D|F|JL)\d{3,5}$')
OWNER = re.compile(r'^(IC|U|Q|CN|J|X|PS|T|FL)\d{1,5}$')
ANY_REF = re.compile(r'^(IC|U|Q|CN|J|X|PS|R|C|L|FB|D|JL|CL)\d{3,5}$')
PIN_NO = re.compile(r'^([A-Z]{1,2}\d{1,2}|\d{1,3})$')
VALUE = re.compile(r'^[\d.]+(u|n|p|k|M|m|V|A|W|%|uH|nH|R)?$|^\d+/\d+W$|^(X5R|X6S|X7R|X7S|C0G|NP0|CH|B|F|J|K)$')
GNDS = {'GND', 'AGND', 'PGND', 'DGND'}
RAIL = re.compile(r'^\+?\d+(\.\d+)?V_')


def plausible_net(l: str) -> bool:
    """A word that can be a net label, not a pin name or part number."""
    if l.endswith(('_', '/')) or l.startswith('_'):
        return False
    if re.match(r'^[A-Z]{1,3}\d{3,6}[A-Z]*$', l):                      # refdes, part numbers
        return False
    if '_' not in l and re.search(r'XX$|\d{4}[A-Z]{0,2}$', l):
        return False
    if re.search(r'-T\d|-GE3|-RL7|NRE$|BTL$|TBL$', l):
        return False
    if re.match(r'^[A-Z]+\d*_([A-Z]{1,2}\d{1,2}|\d{1,2})$', l):        # VDDQ_17, VCC_J10
        return False
    if '_' not in l and not l.startswith('/') and not re.match(r'^\+?\d', l):   # MODE, VOUT
        return False
    if re.match(r'^(VDD|VCC|AVDD|DVDD|VSS|VREF|VPP|VDDQ|VCCQ|VCCK|VDDO)', l):  # pin-name stems
        return False
    return True


def pt_seg(s, x, y):
    ax, ay, bx, by = s[:4]
    vx, vy = bx - ax, by - ay
    L = vx * vx + vy * vy
    t = 0 if L == 0 else max(0, min(1, ((x - ax) * vx + (y - ay) * vy) / L))
    return math.hypot(ax + t * vx - x, ay + t * vy - y)


def merge_words(ws):
    ws = sorted(ws, key=lambda w: (w['rot'], round(w['cy'], 0), w['x']))
    out = []
    for w in ws:
        if out:
            o = out[-1]
            if (o['rot'] == w['rot'] == 0 and abs(o['cy'] - w['cy']) < 0.3 and abs(o['h'] - w['h']) < 0.3
                    and -0.3 < w['x'] - (o['x'] + o['w']) < 0.35 * w['h']):
                o = dict(o)
                o['s'] += w['s']
                o['w'] = w['x'] + w['w'] - o['x']
                o['cx'] = o['x'] + o['w'] / 2
                out[-1] = o
                continue
        out.append(dict(w))
    return out


def closed_boxes(raw, min_size):
    cl = [q for q in raw if q[4]]
    boxes = []
    for k in range(len(cl) - 3):
        q = cl[k:k + 4]
        if abs(q[0][0] - q[3][2]) > 0.01 or abs(q[0][1] - q[3][3]) > 0.01:
            continue
        if not all(abs(s[0] - s[2]) < 0.01 or abs(s[1] - s[3]) < 0.01 for s in q):
            continue
        xs = [v for t in q for v in (t[0], t[2])]
        ys = [v for t in q for v in (t[1], t[3])]
        boxes.append((min(xs), min(ys), max(xs), max(ys)))
    return [b for b in boxes if b[2] - b[0] > min_size and b[3] - b[1] > min_size]


class Page:
    def __init__(self, d: dict):
        self.raw = d['segs']
        self.words = merge_words(d['words'])
        self.dots = d.get('dots', [])
        self.segs = [s for s in self.raw if not s[4] and abs(s[0] - s[2]) + abs(s[1] - s[3]) > 0.05]
        self._wire_components()
        self._index()

    # wires → connected components
    def _wire_components(self, tol=0.35):
        segs = self.segs
        par = list(range(len(segs)))

        def f(i):
            while par[i] != i:
                par[i] = par[par[i]]
                i = par[i]
            return i

        def u(a, b):
            a, b = f(a), f(b)
            if a != b:
                par[a] = b
        C = 2.0
        key = lambda x, y: (int(x // C), int(y // C))
        G = collections.defaultdict(list)
        for i, s in enumerate(segs):
            for x, y in ((s[0], s[1]), (s[2], s[3])):
                G[key(x, y)].append((i, x, y))
        for i, s in enumerate(segs):
            for x, y in ((s[0], s[1]), (s[2], s[3])):
                kx, ky = key(x, y)
                for dx in (-1, 0, 1):
                    for dy in (-1, 0, 1):
                        for j, a, b in G.get((kx + dx, ky + dy), ()):
                            if j != i and abs(a - x) < tol and abs(b - y) < tol:
                                u(i, j)
        H = collections.defaultdict(list)
        for i, s in enumerate(segs):
            xa, xb = sorted((s[0], s[2]))
            ya, yb = sorted((s[1], s[3]))
            for gx in range(int(xa // C) - 1, int(xb // C) + 2):
                for gy in range(int(ya // C) - 1, int(yb // C) + 2):
                    H[(gx, gy)].append(i)
        free = len(self.dots) < 50
        DI = collections.defaultdict(list)
        for x, y, _ in self.dots:
            DI[key(x, y)].append((x, y))

        def dot_at(x, y):
            kx, ky = key(x, y)
            return any(abs(a - x) < 0.9 and abs(b - y) < 0.9 for dx in (-1, 0, 1) for dy in (-1, 0, 1)
                       for a, b in DI.get((kx + dx, ky + dy), ()))
        for i, s in enumerate(segs):
            for x, y in ((s[0], s[1]), (s[2], s[3])):
                if not free and not dot_at(x, y):
                    continue
                for j in H.get(key(x, y), ()):
                    if j != i and pt_seg(segs[j], x, y) < tol:
                        u(i, j)
        self.comp = [f(i) for i in range(len(segs))]
        self.csize = collections.Counter(self.comp)

    def _index(self):
        self.C = 6.0
        self.H = collections.defaultdict(list)
        for i, s in enumerate(self.segs):
            for gx in range(int(min(s[0], s[2]) // self.C), int(max(s[0], s[2]) // self.C) + 1):
                for gy in range(int(min(s[1], s[3]) // self.C), int(max(s[1], s[3]) // self.C) + 1):
                    self.H[(gx, gy)].append(i)

    def nearest(self, x, y, r, big=False):
        best, bd = None, r
        C = self.C
        for gx in range(int((x - r) // C), int((x + r) // C) + 1):
            for gy in range(int((y - r) // C), int((y + r) // C) + 1):
                for i in self.H.get((gx, gy), ()):
                    if big and self.csize[self.comp[i]] < 4:
                        continue
                    d = pt_seg(self.segs[i], x, y)
                    if d < bd:
                        bd, best = d, i
        return best, bd

    # labels on components
    def labels(self):
        boxes = [b for b in closed_boxes(self.raw, 12)
                 if sum(1 for w in self.words if ANY_REF.match(w['s']) and b[0] < w['cx'] < b[2] and b[1] < w['cy'] < b[3]) <= 2]
        labs = collections.defaultdict(set)
        for w in self.words:
            s = w['s'].lstrip('*')
            if any(x0 + 0.5 < w['cx'] < x1 - 0.5 and y0 + 0.5 < w['cy'] < y1 - 0.5 for x0, y0, x1, y1 in boxes):
                continue
            if not LABEL.match(s) or PIN_NO.match(s) or TWO_PIN_REF.match(s) or VALUE.match(s) or OWNER.match(s):
                continue
            best, bd = None, 2.6
            for x, y in ((w['x'] - 0.3, w['cy']), (w['x'] + w['w'] + 0.3, w['cy']), (w['cx'], w['cy'] + w['h'] * 0.55)):
                i, d = self.nearest(x, y, bd, True)
                if i is not None and d < bd:
                    bd, best = d, self.comp[i]
            if best is None and w['rot'] == 0:
                for step in range(3, 19):                 # an off-page connector further along
                    hit = None
                    for x in (w['x'] + w['w'] + step * 0.5, w['x'] - step * 0.5):
                        i, _ = self.nearest(x, w['cy'], 0.7, True)
                        if i is not None:
                            hit = i
                            break
                    if hit is not None:
                        best = self.comp[hit]
                        break
            if best is not None:
                labs[best].add(s)
        return labs

    # capacitors and resistors as drawn
    def two_pin_parts(self):
        syms = []
        (ra0, ra1), (rb0, rb1) = RES_BOX
        for x0, y0, x1, y1 in closed_boxes(self.raw, 0):
            w, h = x1 - x0, y1 - y0
            a, b = sorted((w, h))
            if ra0 < a < ra1 and rb0 < b < rb1:
                cx, cy = (x0 + x1) / 2, (y0 + y1) / 2
                syms.append(('R', cx, cy, [(cx, y0), (cx, y1)] if h > w else [(x0, cy), (x1, cy)]))
        p0, p1 = CAP_PLATE
        g0, g1 = CAP_GAP
        plates = [s for s in self.segs if (abs(s[1] - s[3]) < 0.01 and p0 < abs(s[0] - s[2]) < p1)
                  or (abs(s[0] - s[2]) < 0.01 and p0 < abs(s[1] - s[3]) < p1)]
        PI = collections.defaultdict(list)
        for s in plates:
            PI[(round((s[0] + s[2]) / 2), round((s[1] + s[3]) / 2))].append(s)
        seen = set()
        for s in plates:
            mx, my = (s[0] + s[2]) / 2, (s[1] + s[3]) / 2
            horiz = abs(s[1] - s[3]) < 0.01
            for gx in range(round(mx) - 3, round(mx) + 4):
                for gy in range(round(my) - 3, round(my) + 4):
                    for t in PI.get((gx, gy), ()):
                        if t is s:
                            continue
                        tx, ty = (t[0] + t[2]) / 2, (t[1] + t[3]) / 2
                        if horiz and abs(t[1] - t[3]) < 0.01 and abs(tx - mx) < 0.2 and g0 < abs(ty - my) < g1:
                            k = (round(mx, 1), round(min(my, ty), 1), 'h')
                            if k not in seen:
                                seen.add(k)
                                a, b = sorted((my, ty))
                                syms.append(('C', mx, (a + b) / 2, [(mx, a - 1.5), (mx, b + 1.5)]))
                        if not horiz and abs(t[0] - t[2]) < 0.01 and abs(ty - my) < 0.2 and g0 < abs(tx - mx) < g1:
                            k = (round(min(mx, tx), 1), round(my, 1), 'v')
                            if k not in seen:
                                seen.add(k)
                                a, b = sorted((mx, tx))
                                syms.append(('C', (a + b) / 2, my, [(a - 1.5, my), (b + 1.5, my)]))
        out = []
        for kind, cx, cy, ts in syms:
            cs = []
            for tx, ty in ts:
                i, _ = self.nearest(tx, ty, 1.6)
                cs.append(self.comp[i] if i is not None else None)
            out.append((kind, cx, cy, cs))
        refs = [w for w in self.words if TWO_PIN_REF.match(w['s']) and w['rot'] in (0, 90, 270, -90)]
        pairs = []
        for si, (kind, cx, cy, _) in enumerate(out):
            for ri, w in enumerate(refs):
                letter = re.match(r'^[A-Z]+', w['s']).group(0)
                if (kind == 'C') != (letter == 'C'):
                    continue
                d = math.hypot(w['cx'] - cx, w['cy'] - cy)
                if d < 14:
                    pairs.append((d, si, ri))
        pairs.sort()
        us, ur, res = set(), set(), []
        for d, si, ri in pairs:
            if si in us or ri in ur:
                continue
            us.add(si)
            ur.add(ri)
            res.append((refs[ri]['s'], out[si][3]))
        return res

    # IC pin numbers → stub → owner
    def ic_pins(self, pinmap):
        owners = [w for w in self.words if OWNER.match(w['s']) and w['rot'] in (0, 90, 270, -90)]
        boxes = closed_boxes(self.raw, 15)
        horiz = [i for i, t in enumerate(self.segs) if abs(t[1] - t[3]) < 0.01]
        out = []
        for b in self.words:
            if not PIN_NO.match(b['s']) or b['rot'] != 0:
                continue
            cands = []
            for i in horiz:
                t = self.segs[i]
                xa, xb = sorted((t[0], t[2]))
                if xb < b['x'] - 0.5 or xa > b['x'] + b['w'] + 0.5 or xb - xa > 30:
                    continue
                dy = t[1] - b['cy']
                if 0.3 < dy < 3.4:
                    cands.append((dy, i))
            for _, i in sorted(cands):
                t = self.segs[i]
                xa, xb = sorted((t[0], t[2]))
                bx = [q for q in boxes if q[1] - 0.5 <= t[1] <= q[3] + 0.5
                      and min(abs(q[0] - xa), abs(q[0] - xb), abs(q[2] - xa), abs(q[2] - xb)) < 0.5]
                if not bx:
                    continue
                cand = {o['s'] for q in bx for o in owners
                        if q[0] - 20 < o['cx'] < q[2] + 20 and q[1] - 25 < o['cy'] < q[3] + 5
                        and o['s'] in pinmap and b['s'] in pinmap[o['s']]}
                if len(cand) == 1:
                    out.append((cand.pop(), b['s'], self.comp[i]))
                break
        return out


def vote(pages, parts, unnamed, exclude):
    bynm = {p[0]: p for p in parts}
    pinmap = {p[0]: {n: net for n, net in p[3]} for p in parts}
    votes = collections.defaultdict(collections.Counter)
    ev = collections.defaultdict(lambda: collections.defaultdict(set))

    def add(net, ls, tag):
        ls = [l for l in ls if l != 'GND']
        for l in ls:
            votes[net][l] += 1 / len(ls)
            ev[net][l].add(tag)
    for pno, pg in pages:
        labs = {c: {l for l in s if l in GNDS or plausible_net(l)} for c, s in pg.labels().items()}

        def L(c):
            s = set(labs.get(c, ())) if c is not None else set()
            return (s - GNDS) | ({'GND'} if s & GNDS else set())
        for ref, cs in pg.two_pin_parts():
            bp = bynm.get(ref)
            if not bp or len(bp[3]) != 2 or len(cs) != 2:
                continue
            nets = [n for _, n in bp[3]]
            Ls = [L(c) for c in cs]
            for a, b in (nets, nets[::-1]):
                known = lambda n, ls: (n == 'GND' and 'GND' in ls) or (not unnamed.match(n) and n != 'GND' and n in ls)
                if not (known(a, Ls[0]) or known(b, Ls[1])):
                    continue
                for n, ls in ((a, Ls[0]), (b, Ls[1])):
                    add(n, ls, f'{ref}@p{pno}')
        for owner, pin, c in pg.ic_pins(pinmap):
            if owner in exclude:
                continue
            n = pinmap[owner][pin]
            ls = L(c)
            if n != 'GND' and ls:
                add(n, ls, f'{owner}:{pin}@p{pno}')
    out = {}
    for n, c in votes.items():
        (l, w), = c.most_common(1)
        out[n] = dict(net=n, label=l, w=round(w, 2), total=round(sum(c.values()), 2), n=len(ev[n][l]),
                      alts=[[a, round(b, 2)] for a, b in c.most_common(3)], evidence=sorted(ev[n][l])[:8])
    return out


def decide(res, parts, unnamed):
    used = collections.Counter(n for p in parts for _, n in p[3])

    def accept(x):
        l = x['label']
        if not l or not plausible_net(l):
            return False
        second = x['alts'][1][1] if len(x['alts']) > 1 else 0
        if x['w'] / x['total'] < 0.6 and not (x['n'] >= 5 and x['w'] >= 4 * second):
            return False
        if x['n'] >= 2:
            return True
        if x['w'] != x['total']:
            return False
        return ('_' in l and any(':' in e for e in x['evidence'])) or bool(RAIL.match(l))
    by_label = collections.defaultdict(list)
    for x in res.values():
        if unnamed.match(x['net']) and accept(x):
            by_label[x['label']].append(x)
    ops, skipped = [], []
    for l, v in by_label.items():
        v.sort(key=lambda x: -x['n'])
        top = v[0]
        if len(v) > 1 and top['n'] < 3 * v[1]['n']:
            skipped.append({'label': l, 'why': 'wins on several nets', 'nets': [[x['net'], x['n']] for x in v]})
            continue
        if used.get(l):
            skipped.append({'label': l, 'why': 'already a net name on the board', 'net': top['net']})
            continue
        ops.append({'op': 'renameNet', 'from': top['net'], 'to': l})
    return ops, skipped


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--geometry', required=True, help='folder of page-<n>.json from pdf-geometry.mjs')
    ap.add_argument('--parts', help='board_netlist parts (br_mcp.py netlist); default: ask the MCP server')
    ap.add_argument('--pages', help='page range to use, e.g. 5-31 (default: all files)')
    ap.add_argument('--exclude', default='', help='comma-separated refdes whose pin names are not trusted')
    ap.add_argument('--unnamed', default=r'^(S?Net\d+|N\d+|)$', help='regex: nets that may be renamed')
    ap.add_argument('--out', default='ops.json', help='edit_batch ops to apply')
    ap.add_argument('--report', help='TSV of every net with evidence')
    ap.add_argument('--check', action='store_true', help='list named nets the drawing contradicts')
    a = ap.parse_args()

    if a.parts:
        parts = json.load(open(a.parts))
    else:
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from br_mcp import Client
        parts = Client().netlist()
    rng = None
    if a.pages:
        lo, _, hi = a.pages.partition('-')
        rng = range(int(lo), int(hi or lo) + 1)
    pages = []
    for f in sorted(glob.glob(os.path.join(a.geometry, 'page-*.json')), key=lambda f: int(re.findall(r'\d+', os.path.basename(f))[0])):
        n = int(re.findall(r'\d+', os.path.basename(f))[0])
        if rng and n not in rng:
            continue
        pages.append((n, Page(json.load(open(f)))))
    unnamed = re.compile(a.unnamed)
    res = vote(pages, parts, unnamed, {x for x in a.exclude.split(',') if x})
    ops, skipped = decide(res, parts, unnamed)
    json.dump(ops, open(a.out, 'w'), indent=1, ensure_ascii=False)
    print(f'{len(pages)} pages, {len(res)} nets with evidence, {len(ops)} renames → {a.out}, {len(skipped)} held back')
    for s in skipped[:40]:
        print('  held:', json.dumps(s, ensure_ascii=False))
    if a.report:
        with open(a.report, 'w') as fh:
            fh.write('net\tlabel\tvotes\ttotal\tobservations\talternatives\tevidence\n')
            for x in sorted(res.values(), key=lambda x: x['net']):
                fh.write('\t'.join(str(v) for v in (x['net'], x['label'], x['w'], x['total'], x['n'],
                                                    json.dumps(x['alts'], ensure_ascii=False), ' '.join(x['evidence']))) + '\n')
    if a.check:
        bad = [x for x in res.values() if not unnamed.match(x['net']) and x['net'] != 'GND' and x['label'] != x['net']]
        print(f'{len(bad)} named nets where the drawing points elsewhere:')
        for x in bad:
            print(f"  {x['net']}\t→ {x['label']}\t({x['n']} obs, {x['w']}/{x['total']})\t{' '.join(x['evidence'][:3])}")


if __name__ == '__main__':
    main()
