"""Read one page of a schematic from its drawing (pdf-geometry.mjs JSON).

`Page(json)` turns lines, dots, arcs and words into:
  comp       wire number of every drawn line (lines that connect share one)
  lab        {wire: {label: 'port' | 'wire' | 'end'}}
  parts      {refdes: [{kind, pins: [[number, wire], ...]}]} for two-pin parts
             and check points; a two-pin symbol does not say which pad is
             number 1, so its order means nothing
  sides      one entry per side of an IC or connector outline that has pins:
             own (refdes), stubs {position: wire}, cand {-1, 0, 1: {position:
             pin number}} for numbers above / inside / below the stub (the
             caller picks the one that fits), names {position: pin name}
  trans      [(refdes, [wires])] for transistors drawn as a circle
  attr       {refdes: [(distance, text)]} value, size and XX under a refdes
  unplaced   label-like words that belong to no wire

All sizes are multiples of `k`, the page's own text scale (1.0 = 2.45 points
small text), so an enlarged page reads the same. The factors were measured on
Sony's service-manual drawings; another vendor's symbols may need others.
"""
from __future__ import annotations

import collections
import json
import math
import re

# Refdes as drawn; set_ref_pattern() replaces it for other numbering styles.
REF = re.compile(r'^\*?((?:IC|CN|CL|JL|FB|TH|BH|BZ|FL|PS|SW|TP|P[CDLQRU]|[CRLDFQXTJU])\d{3,5})$')
PIN_NO = re.compile(r'^([A-Z]{1,2}\d{1,2}|\d{1,3})$')
VAL = re.compile(r'^(\d+(\.\d+)?(u|n|p|k|M|m|V|A|W|%|uH|nH|R|kV)?|\d+/\d+W|X5R|X6S|X7R|X7S|C0G|NP0|CH|XX|\d+(\.\d+)?m?Ω.*)$')
LABEL = re.compile(r'^(?=.*[A-Z])[/+]?[A-Z0-9][A-Z0-9_./+\-#]*$')
OWNER = re.compile(r'^(IC|Q|CN|X|D|T|FL|PS|J|SW|BH|BZ|L|U|P[QU])\d')
CHECKPOINT = re.compile(r'^(CL|JL|TP)\d')


def set_ref_pattern(p: str) -> None:
    global REF
    REF = re.compile(r'^\*?(' + p + r')$')


def prefix(ref: str) -> str:
    return re.match(r'[A-Z]*', ref).group(0)


def key(x, y, C):
    return (int(x // C), int(y // C))


def near(a, b, t):
    return abs(a - b) < t


def pt_seg(s, x, y):
    """distance from a point to a segment"""
    ax, ay, bx, by = s[:4]
    vx, vy = (bx - ax, by - ay)
    L = vx * vx + vy * vy
    t = 0 if L == 0 else max(0, min(1, ((x - ax) * vx + (y - ay) * vy) / L))
    return math.hypot(ax + t * vx - x, ay + t * vy - y)


def rot90(w):
    return w['rot'] in (90, -90, 270)


def box(w):
    """Word box in page coordinates; text runs up (-90) or down (90) from its start."""
    if rot90(w):
        x0, x1 = (w['x'] - w['h'], w['x']) if w['rot'] == -90 else (w['x'], w['x'] + w['h'])
        y0, y1 = (w['y'] - w['w'], w['y']) if w['rot'] == -90 else (w['y'], w['y'] + w['w'])
        return (x0, y0, x1, y1)
    if w['rot'] in (180, -180):
        return (w['x'] - w['w'], w['y'], w['x'], w['y'] + w['h'])
    return (w['x'], w['y'] - w['h'], w['x'] + w['w'], w['y'])


def starts_inside(b, x0, y0, x1, y1):
    """a line that begins inside a box and does not leave it"""
    return (b[0] + 0.05 < x0 < b[2] - 0.05 and b[1] + 0.05 < y0 < b[3] - 0.05
            and b[0] - 0.05 < x1 < b[2] + 0.05 and b[1] - 0.05 < y1 < b[3] + 0.05)


def join_words(ws):
    """Join names the PDF splits: "D85_X_" + "P", "D85_..TX0" + "P", "/" + "RESET_N"."""
    out = []
    for rot in sorted({w['rot'] for w in ws}):
        g = [w for w in ws if w['rot'] == rot]
        ax = (lambda w: w['x']) if rot == 0 else (lambda w: -w['y']) if rot == -90 else (lambda w: w['y']) if rot == 90 else lambda w: -w['x']
        ln = (lambda w: w['y']) if rot in (0, 180, -180) else lambda w: w['x']
        g.sort(key=lambda w: (round(ln(w) / 0.3), ax(w)))
        for w in g:
            w = dict(w)
            if out and out[-1]['rot'] == rot:
                o = out[-1]
                gap = ax(w) - (ax(o) + o['w'])
                if abs(ln(o) - ln(w)) < 0.3 and abs(o['h'] - w['h']) < 0.3 and (-0.5 * w['h'] < gap):
                    tail = re.match('^[PNM]$', w['s']) and (o['s'].endswith('_') or re.search(r'(\d|[RT]X)$', o['s']))
                    digit = re.match(r'^\d$', w['s']) and o['s'].endswith('_')
                    j = (gap < 0.35 * w['h']
                         or (gap < 1.2 * w['h'] and '_' in o['s'] and (tail or digit))
                         or (gap < 1.2 * w['h'] and o['s'] == '/' and '_' in w['s']))
                    if j:
                        us = '' if o['s'].endswith('_') or re.search('[RT]X$', o['s']) or (not re.match('^[PNM]$', w['s'])) or (gap < 0.35 * w['h']) else '_'
                        o['s'] += us + w['s']
                        o['w'] = ax(w) + w['w'] - ax(o)
                        continue
            out.append(w)
    for w in out:
        x0, y0, x1, y1 = box(w)
        w['b'] = (x0, y0, x1, y1)
        w['cx'] = (x0 + x1) / 2
        w['cy'] = (y0 + y1) / 2
    return out


class Page:
    """One page, read. See the module text for the attributes."""

    def __init__(self, d):
        self.no = d['page']
        hs = sorted((w['h'] for w in d['words'] if w['h'] < 8))
        self.k = k = hs[len(hs) // 2] / 2.45
        self.words = join_words(d['words'])
        self.text = [w for w in self.words if w['h'] < 3.6 * k]
        self.refs = [(REF.match(w['s']).group(1), w) for w in self.words if REF.match(w['s']) and w['h'] < 8 * k]
        loops = self._loops(d['segs'])
        self.closed = [q for q in d['segs'] if q[4]]
        self.boxes = self._rects() + loops
        self.dots = [q for q in d['dots']]
        self.circles = d['circles']
        self.curves = d['curves']
        W = [[*q[:4], q[5], 0] for q in d['segs'] if not q[4] and math.hypot(q[0] - q[2], q[1] - q[3]) > 0.05 * k and (q[6] < 0.35 * k + 0.1)]
        W += [[*q[:4], q[4], 1] for q in d['rails']]
        self.groups = self._box_groups()
        self.W = self._cut(W)
        self._connect()
        self._labels()
        self.parts = collections.defaultdict(list)
        self._two_pin()
        self._checkpoints()
        self._ic()
        self._transistors()
        self._attrs()

    def _loops(self, segs):
        """outlines drawn as four to eight lines in a row that return to their start; marks them closed"""
        out = []
        i = 0
        n = len(segs)
        while i < n:
            if segs[i][4]:
                i += 1
                continue
            j = i
            pts = [segs[i][:2], segs[i][2:4]]
            done = False
            while j + 1 < n and (not segs[j + 1][4]) and (j - i < 9) and near(segs[j + 1][0], pts[-1][0], 0.02) and near(segs[j + 1][1], pts[-1][1], 0.02):
                j += 1
                pts.append(segs[j][2:4])
                if j - i >= 3 and near(pts[-1][0], pts[0][0], 0.02) and near(pts[-1][1], pts[0][1], 0.02):
                    done = True
                    break
            if done and all((near(a[0], b[0], 0.02) or near(a[1], b[1], 0.02) for a, b in zip(pts, pts[1:]))):
                xs = [a[0] for a in pts]
                ys = [a[1] for a in pts]
                if max(xs) - min(xs) > 4 * self.k and max(ys) - min(ys) > 4 * self.k:
                    out.append((min(xs), min(ys), max(xs), max(ys)))
                    for t in range(i, j + 1):
                        segs[t][4] = 1
                i = j + 1
            else:
                i += 1
        return out

    def _rects(self):
        """rectangles drawn as one closed path of four sides"""
        out = []
        q = self.closed
        i = 0
        while i + 3 < len(q):
            t = q[i:i + 4]
            if near(t[0][0], t[3][2], 0.02) and near(t[0][1], t[3][3], 0.02) and all((near(a[0], a[2], 0.02) or near(a[1], a[3], 0.02) for a in t)):
                xs = [v for a in t for v in (a[0], a[2])]
                ys = [v for a in t for v in (a[1], a[3])]
                out.append((min(xs), min(ys), max(xs), max(ys)))
                i += 4
            else:
                i += 1
        return out

    def _box_groups(self):
        """IC outlines; stacked table cells (connectors) become one outline"""
        k = self.k
        B = [b for b in self.boxes if b[2] - b[0] > 7.9 * k and b[3] - b[1] > 4 * k and (b[2] - b[0] < 700)]
        par = list(range(len(B)))

        def f(i):
            while par[i] != i:
                i = par[i]
            return i
        for i in range(len(B)):
            for j in range(i):
                a, b = (B[i], B[j])
                ox = min(a[2], b[2]) - max(a[0], b[0])
                oy = min(a[3], b[3]) - max(a[1], b[1])
                if abs(ox) < 0.1 and oy > 2 * k or (abs(oy) < 0.1 and ox > 2 * k):
                    par[f(i)] = f(j)
        g = collections.defaultdict(list)
        for i, b in enumerate(B):
            g[f(i)].append(b)
        out = []
        for v in g.values():
            bb = (min((b[0] for b in v)), min((b[1] for b in v)), max((b[2] for b in v)), max((b[3] for b in v)))
            if bb[2] - bb[0] > 8 * k and bb[3] - bb[1] > 8 * k:
                out.append({'b': bb, 'cells': v})
        # owner: a refdes inside, else the nearest one just outside
        for o in out:
            x0, y0, x1, y1 = o['b']
            ins = [(r, w) for r, w in self.refs if x0 < w['cx'] < x1 and y0 < w['cy'] < y1]
            o['inside'] = len(ins)
            own = [(r, w) for r, w in ins if OWNER.match(r)]
            names = {r for r, _ in own}
            if len(names) == 1 and len(ins) <= 2:
                o['own'] = names.pop()
                continue
            if ins:
                o['own'] = None
                continue
            c = []
            for r, w in self.refs:
                if not OWNER.match(r):
                    continue
                dx = max(x0 - w['b'][2], w['b'][0] - x1, 0)
                dy = max(y0 - w['b'][3], w['b'][1] - y1, 0)
                c.append((math.hypot(dx, dy), r))
            c.sort()
            o['own'] = c[0][1] if c and c[0][0] < 9 * k else None
        return out

    def _cut(self, W):
        """drop the lines that belong to symbols; what is left is wiring"""
        k = self.k
        out = []
        self.through = []
        circ = [c for c in self.circles if c[2] > 7 * k]
        ob = [g['b'] for g in self.groups if g['own'] and g['inside'] <= 2]
        small = [q for q in W if not q[5] and math.hypot(q[0] - q[2], q[1] - q[3]) < 6 * k] + [q for q in self.closed if math.hypot(q[0] - q[2], q[1] - q[3]) < 6 * k]
        H = collections.defaultdict(list)
        for q in small:
            H[key((q[0] + q[2]) / 2, (q[1] + q[3]) / 2, 8 * k)].append(q)
        for q in W:
            x0, y0, x1, y1 = q[:4]
            if not q[5]:
                if any((math.hypot(x0 - c[0], y0 - c[1]) < c[2] / 2 - 0.05 * k and math.hypot(x1 - c[0], y1 - c[1]) < c[2] / 2 - 0.05 * k for c in circ)):
                    continue
                if any(starts_inside(b, x0, y0, x1, y1) or starts_inside(b, x1, y1, x0, y0) for b in ob):
                    continue
                L = math.hypot(x0 - x1, y0 - y1)
                if 7.1 * k < L < 11 * k and (near(x0, x1, 0.02) or near(y0, y1, 0.02)):
                    # a line through the body of a fuse, bead or diode is the part, not a wire
                    hz = near(y0, y1, 0.02)
                    mx, my = ((x0 + x1) / 2, (y0 + y1) / 2)
                    n = 0
                    gx, gy = key(mx, my, 8 * k)
                    for i in (-1, 0, 1):
                        for j in (-1, 0, 1):
                            for t in H.get((gx + i, gy + j), ()):
                                if t is q or t[:4] == q[:4]:
                                    continue
                                a = [(t[0] - mx, t[1] - my), (t[2] - mx, t[3] - my)]
                                if not hz:
                                    a = [(b, c) for c, b in a]
                                if all((abs(u) < 3 * k and abs(v) < 1.6 * k for u, v in a)) and a[0][1] * a[1][1] <= 0.01:
                                    n += 1
                    if n >= (2 if 7.9 * k < L < 8.3 * k else 4):
                        self.through.append(((x0, y0), (x1, y1), hz))
                        continue
            out.append(q)
        return out

    def _connect(self, tol=0.12):
        """wires join where ends meet and where a junction dot is drawn, not where lines cross"""
        k = self.k
        W = self.W
        tol = max(tol, 0.06 * k)
        par = list(range(len(W)))

        def f(i):
            while par[i] != i:
                par[i] = par[par[i]]
                i = par[i]
            return i

        def u(a, b):
            par[f(a)] = f(b)
        C = 2 * k
        self.C = C
        E = collections.defaultdict(list)
        H = self.H = collections.defaultdict(list)
        for i, q in enumerate(W):
            for x, y in ((q[0], q[1]), (q[2], q[3])):
                E[key(x, y, C)].append((i, x, y))
            for gx in range(int(min(q[0], q[2]) // C), int(max(q[0], q[2]) // C) + 1):
                for gy in range(int(min(q[1], q[3]) // C), int(max(q[1], q[3]) // C) + 1):
                    H[gx, gy].append(i)
        self.E = E
        for i, q in enumerate(W):
            for x, y in ((q[0], q[1]), (q[2], q[3])):
                kx, ky = key(x, y, C)
                for a in (-1, 0, 1):
                    for b in (-1, 0, 1):
                        for j, ex, ey in E.get((kx + a, ky + b), ()):
                            if j != i and abs(ex - x) < tol and (abs(ey - y) < tol):
                                u(i, j)
        for x, y, d, _ in self.dots:
            if d < 1.2 * k or d > 2.4 * k:
                continue
            on = self.at(x, y, 0.2 * k + 0.05)
            for j in on[1:]:
                u(on[0], j)
        self.comp = [f(i) for i in range(len(W))]
        self.len = collections.Counter()
        for i, q in enumerate(W):
            self.len[self.comp[i]] += math.hypot(q[0] - q[2], q[1] - q[3]) if near(q[0], q[2], 0.02) or near(q[1], q[3], 0.02) else 0

    def at(self, x, y, r):
        """indices of the lines within r of a spot"""
        C = self.C
        out = set()
        for gx in range(int((x - r) // C), int((x + r) // C) + 1):
            for gy in range(int((y - r) // C), int((y + r) // C) + 1):
                for i in self.H.get((gx, gy), ()):
                    if pt_seg(self.W[i], x, y) <= r:
                        out.add(i)
        return sorted(out)

    def comp_at(self, x, y, r=None):
        """the wire whose END is at this spot, else one passing through"""
        r = r or 0.25 * self.k + 0.05
        best = None
        for i in self.at(x, y, r):
            q = self.W[i]
            d = min(math.hypot(q[0] - x, q[1] - y), math.hypot(q[2] - x, q[3] - y))
            if best is None or d < best[0]:
                best = (d, i)
        return self.comp[best[1]] if best else None

    def _labels(self):
        """net labels: words that look like one, outside every IC outline, on a wire"""
        k = self.k
        self.lab = collections.defaultdict(dict)
        obs = [g['b'] for g in self.groups if g['own'] and g['inside'] <= 2]
        deg = collections.Counter()
        for w in self.text:
            t = w['s'].lstrip('*')
            if REF.match(w['s']) or VAL.match(t) or PIN_NO.match(t) or (not LABEL.match(t)) or (len(t) < 3):
                continue
            if any((b[0] < w['cx'] < b[2] and b[1] < w['cy'] < b[3] for b in obs)):
                continue
            x0, y0, x1, y1 = w['b']
            v = rot90(w)
            hit = None
            # off-page connector: a wire end a little beyond either end of the word, on its line
            c = []
            for ex, ey in self._ends_near(w['b'], 9.5 * k):
                if not v:
                    along = max(x0 - ex, ex - x1)
                    off = abs(ey - w['cy'])
                else:
                    along = max(y0 - ey, ey - y1)
                    off = abs(ex - w['cx'])
                if along > -0.6 * k and off < 1.3 * k:
                    q = self.comp_at(ex, ey)
                    if q is not None and self.len[q] > 3 * k and self._straight(ex, ey, v):
                        c.append((along + 2 * off, q))
            c.sort()
            if c and self._chevron(w):
                hit = (c[0][1], 'port')
            if hit is None:
                b = []
                for f_ in (0.15, 0.5, 0.85):
                    px, py = (x0 + f_ * (x1 - x0), y1) if not v else (x1 if w['rot'] == -90 else x0, y0 + f_ * (y1 - y0))
                    for i in self.at(px, py, 1.5 * k):
                        q = self.W[i]
                        if near(q[1], q[3], 0.02) and (not v) or (near(q[0], q[2], 0.02) and v):
                            if self.len[self.comp[i]] > 4 * k:
                                b.append((abs(q[1] - py if not v else q[0] - px), self.comp[i]))
                b.sort()
                if b:
                    hit = (b[0][1], 'wire')
            if hit is None and c:
                hit = (c[0][1], 'end')
            if hit and hit[1] != 'port' and ('_' not in t) and (not t.startswith('/')) and (not (hit[1] == 'wire' and re.match('^[A-Z]{3,}\\d$', t))):
                hit = None
            if hit:
                self.lab[hit[0]].setdefault(t, hit[1])
            else:
                deg[t] += 1
        self.unplaced = deg

    def _straight(self, x, y, v):
        """a wire of some length runs along the word's direction here"""
        for i in self.at(x, y, 0.15):
            q = self.W[i]
            if (near(q[1], q[3], 0.02) if not v else near(q[0], q[2], 0.02)) and math.hypot(q[0] - q[2], q[1] - q[3]) > 1.5 * self.k:
                return True
        return False

    def _chevron(self, w):
        """an off-page arrow (diagonal strokes) beside the word"""
        k = self.k
        x0, y0, x1, y1 = w['b']
        for i in self.at((x0 + x1) / 2, (y0 + y1) / 2, max(x1 - x0, y1 - y0) / 2 + 5 * k):
            q = self.W[i]
            if not q[5] and abs(q[0] - q[2]) > 0.4 * k and (abs(q[1] - q[3]) > 0.4 * k) and (math.hypot(q[0] - q[2], q[1] - q[3]) < 3 * k):
                return True
        return False

    def _ends_near(self, b, r):
        out = []
        C = self.C
        for gx in range(int((b[0] - r) // C), int((b[2] + r) // C) + 1):
            for gy in range(int((b[1] - r) // C), int((b[3] + r) // C) + 1):
                for i, x, y in self.E.get((gx, gy), ()):
                    out.append((x, y))
        return out

    def _two_pin(self):
        """find the symbols of two-pin parts and give each the refdes that fits best overall"""
        k = self.k
        sy = []
        for b in self.boxes:
            w, h = (b[2] - b[0], b[3] - b[1])
            a, c = sorted((w, h))
            cx, cy = ((b[0] + b[2]) / 2, (b[1] + b[3]) / 2)
            ends = [(cx, b[1]), (cx, b[3])] if h > w else [(b[0], cy), (b[2], cy)]
            if 1.45 * k < a < 2.1 * k and 2.9 * k < c < 9 * k:
                sy.append(('R', cx, cy, ends))
            elif 1.1 * k < a < 1.45 * k and 2.2 * k < c < 2.75 * k:
                sy.append(('TH', cx, cy, ends))
        for a, b, hz in self.through:
            sy.append(('DF', (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, [a, b]))
        # capacitors: two parallel plates, each with a wire ending on its middle
        PL = collections.defaultdict(list)
        for q in self.W:
            L = math.hypot(q[0] - q[2], q[1] - q[3])
            if not q[5] and 3 * k < L < 4.6 * k and (near(q[0], q[2], 0.02) or near(q[1], q[3], 0.02)):
                PL[key((q[0] + q[2]) / 2, (q[1] + q[3]) / 2, 3 * k)].append(q)
        seen = set()
        for cell in list(PL):
            for q in PL[cell]:
                hz = near(q[1], q[3], 0.02)
                mx, my = ((q[0] + q[2]) / 2, (q[1] + q[3]) / 2)
                for i in (-1, 0, 1):
                    for j in (-1, 0, 1):
                        for t in PL.get((cell[0] + i, cell[1] + j), ()):
                            if t is q or near(t[1], t[3], 0.02) != hz:
                                continue
                            tx, ty = ((t[0] + t[2]) / 2, (t[1] + t[3]) / 2)
                            along, off = (ty - my, tx - mx) if hz else (tx - mx, ty - my)
                            if 1.05 * k < along < 2.4 * k and abs(off) < 0.1 * k:
                                kk = (round(mx, 1), round(my, 1), hz)
                                if kk not in seen:
                                    seen.add(kk)
                                    sy.append(('C', (mx + tx) / 2, (my + ty) / 2, [(mx, my), (tx, ty)]))
        # coils: arcs in a row between two wire ends
        A = [c for c in self.curves]
        used = set()
        for i, c in enumerate(A):
            if i in used or max(c[6] - c[4], c[7] - c[5]) > 1.2 * k:
                continue
            chain = [i]
            used.add(i)
            ends = [(c[0], c[1]), (c[2], c[3])]
            grow = True
            while grow:
                grow = False
                for j, e in enumerate(A):
                    if j in used or max(e[6] - e[4], e[7] - e[5]) > 1.2 * k:
                        continue
                    for a, b in (((e[0], e[1]), (e[2], e[3])), ((e[2], e[3]), (e[0], e[1]))):
                        for z in (0, 1):
                            if math.hypot(a[0] - ends[z][0], a[1] - ends[z][1]) < 0.05 and j not in used:
                                ends[z] = b
                                used.add(j)
                                chain.append(j)
                                grow = True
            L = math.hypot(ends[0][0] - ends[1][0], ends[0][1] - ends[1][1])
            if 3.8 * k < L < 12 * k and (near(ends[0][0], ends[1][0], 0.1) or near(ends[0][1], ends[1][1], 0.1)):
                sy.append(('L', (ends[0][0] + ends[1][0]) / 2, (ends[0][1] + ends[1][1]) / 2, ends))
        self.symbols = sy
        ok = {'R': ('R', 'TH', 'PR'), 'TH': ('TH',), 'DF': ('F', 'FB', 'D', 'L', 'PD', 'PL'), 'C': ('C', 'PC'), 'L': ('L', 'FB', 'PL')}
        # the best pairing over all of them, not first come first served: rows of
        # identical parts drawn close together depend on it
        pairs = []
        for i, (kd, cx, cy, _) in enumerate(sy):
            for j, (r, w) in enumerate(self.refs):
                if prefix(r) not in ok[kd]:
                    continue
                x0, y0, x1, y1 = w['b']
                d = math.hypot(max(x0 - cx, cx - x1, 0), max(y0 - cy, cy - y1, 0))
                d2 = math.hypot(w['cx'] - cx, w['cy'] - cy)
                if d < 16 * k:
                    pairs.append((d + 0.25 * d2, i, j))
        asg = assign(pairs)
        for i, j, d in asg:
            kd, cx, cy, ends = sy[i]
            r = self.refs[j][0]
            cs = [self.comp_at(*e, r=0.3 * k + 0.05) for e in ends]
            self.parts[r].append({'kind': kd, 'pins': [[str(z + 1), cs[z]] for z in (0, 1)], 'd': round(d / k, 1)})
        ui = {a for a, _, _ in asg}
        uj = {b for _, b, _ in asg}
        pairs = []
        for i, (kd, cx, cy, ends) in enumerate(sy):
            if i in ui:
                continue
            for j, (r, w) in enumerate(self.refs):
                if j in uj or r in self.parts or prefix(r) not in ok[kd]:
                    continue
                x0, y0, x1, y1 = w['b']
                d = math.hypot(max(x0 - cx, cx - x1, 0), max(y0 - cy, cy - y1, 0))
                dy = abs(w['cy'] - cy) if not rot90(w) else abs(w['cx'] - cx)
                if d < 30 * k or (d < 170 * k and dy < 7 * k):
                    pairs.append((d + 4 * dy, i, j))
        # what is left may be named from further away, along the same line
        a2 = assign(pairs)
        for i, j, d in a2:
            pins = [[str(z + 1), self.comp_at(*sy[i][3][z], r=0.3 * k + 0.05)] for z in (0, 1)]
            self.parts[self.refs[j][0]].append({'kind': sy[i][0], 'pins': pins, 'd': round(d / k, 1)})
        asg += a2
        self.sym_left = [sy[i] for i in set(range(len(sy))) - {a for a, _, _ in asg}]

    def _checkpoints(self):
        """small stroked circles with a CL/JL/TP refdes"""
        k = self.k
        pairs = []
        cc = [c for c in self.circles if 2.4 * k < c[2] < 3.1 * k]
        uq = []
        for c in cc:
            if not any((math.hypot(c[0] - u[0], c[1] - u[1]) < 0.3 for u in uq)):
                uq.append(c)
        rr = [(r, w) for r, w in self.refs if CHECKPOINT.match(r)]
        for i, c in enumerate(uq):
            for j, (r, w) in enumerate(rr):
                x0, y0, x1, y1 = w['b']
                d = math.hypot(max(x0 - c[0], c[0] - x1, 0), max(y0 - c[1], c[1] - y1, 0))
                d2 = math.hypot(w['cx'] - c[0], w['cy'] - c[1])
                if d < 11 * k:
                    pairs.append((d + 0.25 * d2, i, j))
        for i, j, d in assign(pairs):
            c = uq[i]
            q = self.comp_at(c[0], c[1], 1.5 * k)
            self.parts[rr[j][0]].append({'kind': 'CL', 'pins': [['1', q]], 'd': round(d / k, 1)})
        self.cl_left = len(uq) - sum((1 for r in self.parts if CHECKPOINT.match(r)))

    def _ic(self):
        """pins of ICs and connectors: wires that end on the outline, their numbers and names"""
        k = self.k
        nums = [w for w in self.text if PIN_NO.match(w['s'])]
        names = [w for w in self.text if not PIN_NO.match(w['s']) and (not REF.match(w['s']))]
        self.sides = []
        for g in self.groups:
            if not g['own'] or g['inside'] > 2:
                continue
            x0, y0, x1, y1 = g['b']
            pins = []
            for side in 'LRTB':
                stubs = {}
                for i, q in enumerate(self.W):
                    for (x, y), (u, v) in (((q[0], q[1]), (q[2], q[3])), ((q[2], q[3]), (q[0], q[1]))):
                        if x0 < x < x1 and y0 < y < y1:
                            if near(y, v, 0.02) and side == 'L' and (u < x0 - 0.3 * k) and (x < x0 + 7 * k):
                                x = x0
                            elif near(y, v, 0.02) and side == 'R' and (u > x1 + 0.3 * k) and (x > x1 - 7 * k):
                                x = x1
                            elif near(x, u, 0.02) and side == 'T' and (v < y0 - 0.3 * k) and (y < y0 + 7 * k):
                                y = y0
                            elif near(x, u, 0.02) and side == 'B' and (v > y1 + 0.3 * k) and (y > y1 - 7 * k):
                                y = y1
                            else:
                                continue
                        if side == 'L' and near(x, x0, 0.15) and (y0 - 0.1 < y < y1 + 0.1) and (u < x - 0.5 * k):
                            stubs[round(y, 1)] = (x, y, i)
                        if side == 'R' and near(x, x1, 0.15) and (y0 - 0.1 < y < y1 + 0.1) and (u > x + 0.5 * k):
                            stubs[round(y, 1)] = (x, y, i)
                        if side == 'T' and near(y, y0, 0.15) and (x0 - 0.1 < x < x1 + 0.1) and (v < y - 0.5 * k):
                            stubs[round(x, 1)] = (x, y, i)
                        if side == 'B' and near(y, y1, 0.15) and (x0 - 0.1 < x < x1 + 0.1) and (v > y + 0.5 * k):
                            stubs[round(x, 1)] = (x, y, i)
                if not stubs:
                    continue
                hz = side in 'LR'
                cand = {}
                for sign in (-1, 1, 0):
                    got = {}
                    for pos, (x, y, i) in stubs.items():
                        best = None
                        for w in nums:
                            if hz:
                                out = x0 - w['cx'] if side == 'L' else w['cx'] - x1
                                off = w['cy'] - y
                            else:
                                out = y0 - w['cy'] if side == 'T' else w['cy'] - y1
                                off = w['cx'] - x
                            if sign == 0:
                                okk = -11 * k < out < 0 and abs(off) < 1.6 * k
                                sc = abs(out) / 10 + abs(off)
                            else:
                                okk = 0 < out < 7.5 * k and 0.3 * k < sign * off < 3.4 * k
                                sc = abs(off) + out / 20
                            if okk and (best is None or sc < best[0]):
                                best = (sc, w)
                        if best:
                            got[pos] = (best[1]['s'], round(best[0], 2))
                    cand[sign] = got
                nm = {}
                for pos, (x, y, i) in stubs.items():
                    best = None
                    for w in names:
                        b = w['b']
                        if hz:
                            inn = b[0] - x0 if side == 'L' else x1 - b[2]
                            off = abs(w['cy'] - y)
                        else:
                            inn = b[1] - y0 if side == 'T' else y1 - b[3]
                            off = abs(w['cx'] - x)
                        if -1 * k < inn < 9 * k and off < 2.2 * k and (best is None or off < best[0]):
                            best = (off, w['s'])
                    if best:
                        nm[pos] = best[1]
                self.sides.append({
                    'own': g['own'], 'side': side, 'stubs': {p: self.comp[v[2]] for p, v in stubs.items()},
                    'cand': {sg: {p: v[0] for p, v in c.items()} for sg, c in cand.items()}, 'names': nm})

    def _transistors(self):
        """transistors drawn in a circle: the wires that enter it, without telling the pins apart"""
        k = self.k
        self.trans = []
        for c in self.circles:
            if c[2] < 7 * k:
                continue
            cs = set()
            for i, q in enumerate(self.W):
                for (x, y), (u, v) in (((q[0], q[1]), (q[2], q[3])), ((q[2], q[3]), (q[0], q[1]))):
                    if math.hypot(x - c[0], y - c[1]) < c[2] / 2 + 0.1 * k and math.hypot(u - c[0], v - c[1]) > c[2] / 2 + 0.1 * k:
                        cs.add(self.comp[i])
            best = None
            for r, w in self.refs:
                if prefix(r) not in ('Q', 'X', 'D', 'PQ'):
                    continue
                x0, y0, x1, y1 = w['b']
                d = math.hypot(max(x0 - c[0], c[0] - x1, 0), max(y0 - c[1], c[1] - y1, 0))
                if d < c[2] / 2 + 9 * k and (best is None or d < best[0]):
                    best = (d, r)
            if best and cs:
                self.trans.append((best[1], sorted(cs)))

    def _attrs(self):
        """value, size code and the XX (not fitted) mark under each refdes"""
        k = self.k
        self.attr = {}
        VS = re.compile('^(0402|0603|1005|1106|1608|1709|2012|2520|3216|3225)$')
        for r, w in self.refs:
            x0, y0, x1, y1 = w['b']
            got = []
            for t in self.text:
                if t is w or t['rot'] != w['rot'] or REF.match(t['s']):
                    continue
                b = t['b']
                if not rot90(w):
                    dy = t['cy'] - w['cy']
                    ox = min(b[2], x1) - max(b[0], x0)
                    if -0.3 * k < dy < 14.5 * k and ox > -0.5 * k and (abs(t['cx'] - w['cx']) < 5 * k) or (abs(dy) < 0.6 * k and 0 < b[0] - x1 < 32 * k):
                        got.append((round(dy / k, 1), t['s']))
                else:
                    dx = (t['cx'] - w['cx']) * (1 if w['rot'] == -90 else -1)
                    oy = min(b[3], y1) - max(b[1], y0)
                    if -0.3 * k < dx < 14.5 * k and oy > -0.5 * k and (abs(t['cy'] - w['cy']) < 5 * k) or (abs(dx) < 0.6 * k and 0 < y0 - b[3] < 32 * k):
                        got.append((round(dx / k, 1), t['s']))
            got.sort()
            self.attr[r] = [g for g in got]


def assign(pairs):
    """as many pairs as possible, at the least total cost (Hungarian, per connected group)"""
    if not pairs:
        return []
    cost = {}
    for d, i, j in pairs:
        cost[i, j] = min(d, cost.get((i, j), 1000000000.0))
    par = {}

    def f(a):
        par.setdefault(a, a)
        while par[a] != a:
            par[a] = par[par[a]]
            a = par[a]
        return a
    for i, j in cost:
        par[f(('i', i))] = f(('j', j))
    G = collections.defaultdict(lambda: (set(), set()))
    for i, j in cost:
        g = G[f(('i', i))]
        g[0].add(i)
        g[1].add(j)
    top = max(cost.values())
    BIG = top * 40 + 1000
    out = []
    for I, J in G.values():
        I = sorted(I)
        J = sorted(J)
        flip = len(I) > len(J)
        A, B = (J, I) if flip else (I, J)
        n, m = (len(A), len(B))
        c = lambda a, b: cost.get((B[b], A[a]) if flip else (A[a], B[b]), BIG)
        INF = 1e+18
        u = [0] * (n + 1)
        v = [0] * (m + 1)
        p = [0] * (m + 1)
        way = [0] * (m + 1)
        for i in range(1, n + 1):
            p[0] = i
            j0 = 0
            mv = [INF] * (m + 1)
            used = [False] * (m + 1)
            while True:
                used[j0] = True
                i0 = p[j0]
                dl = INF
                j1 = 0
                for j in range(1, m + 1):
                    if not used[j]:
                        cur = c(i0 - 1, j - 1) - u[i0] - v[j]
                        if cur < mv[j]:
                            mv[j] = cur
                            way[j] = j0
                        if mv[j] < dl:
                            dl = mv[j]
                            j1 = j
                for j in range(m + 1):
                    if used[j]:
                        u[p[j]] += dl
                        v[j] -= dl
                    else:
                        mv[j] -= dl
                j0 = j1
                if p[j0] == 0:
                    break
            while j0:
                j1 = way[j0]
                p[j0] = p[j1]
                j0 = j1
        for j in range(1, m + 1):
            if p[j]:
                a, b = (A[p[j] - 1], B[j - 1])
                k = (b, a) if flip else (a, b)
                if k in cost:
                    out.append((*k, cost[k]))
    return out
