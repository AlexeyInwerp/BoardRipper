/**
 * Footprints for parts added in the editor: a pin pattern from a few numbers,
 * and presets for the parts a repair board needs most (chip R / C / L, diodes,
 * SOT, SOIC, QFN, BGA). Sizes are typical IPC land patterns in mils — close
 * enough to place a part where it sits on the board, not a footprint library.
 */
import type { NewPin } from './board-edit';

export type FootprintLayout = 'row' | 'dual' | 'quad' | 'grid' | 'sot23';

export interface FootprintSpec {
  layout: FootprintLayout;
  /** Pins for row / dual / quad / sot23; for grid, rows × cols. */
  count: number;
  /** Pin-to-pin pitch along a row, mils. */
  pitch: number;
  /** Pad size, mils (width along x as placed). */
  padW: number;
  padH: number;
  /** dual / sot23: centre-to-centre distance between the two rows; quad: between opposite sides. 0 = derived. */
  span?: number;
  /** grid: rows and columns. */
  rows?: number;
  cols?: number;
  /** grid: leave out a square of this many balls a side in the centre. */
  hole?: number;
}

/** BGA row letters as JEDEC writes them (no I, O, Q, S, X, Z). */
const ROW = 'ABCDEFGHJKLMNPRTUVWY';
export function bgaRowName(r: number): string {
  if (r < ROW.length) return ROW[r];
  return ROW[Math.floor(r / ROW.length) - 1] + ROW[r % ROW.length];
}

export function footprintPins(s: FootprintSpec): NewPin[] {
  const n = Math.max(1, Math.min(4000, Math.floor(s.count)));
  const { pitch, padW, padH } = s;
  const pins: NewPin[] = [];
  const pin = (k: number, dx: number, dy: number, w = padW, h = padH): NewPin => ({ number: String(k), dx, dy, w, h });
  switch (s.layout) {
    case 'row':
      for (let i = 0; i < n; i++) pins.push(pin(i + 1, (i - (n - 1) / 2) * pitch, 0));
      return pins;
    case 'sot23': {
      // 3 pins: 1 and 2 on one side, 3 opposite; 5/6 pins: 3 a side.
      const span = s.span || 90;
      if (n <= 3) {
        pins.push(pin(1, -pitch, span / 2), pin(2, pitch, span / 2), pin(3, 0, -span / 2));
        return pins.slice(0, n);
      }
      const per = Math.ceil(n / 2);
      for (let i = 0; i < n; i++) {
        const bottom = i < per, j = bottom ? i : i - per;
        const x = bottom ? (j - (per - 1) / 2) * pitch : ((per - 1) / 2 - j) * pitch;
        pins.push(pin(i + 1, x, bottom ? span / 2 : -span / 2));
      }
      return pins;
    }
    case 'dual': {
      const per = Math.ceil(n / 2);
      const span = s.span || Math.max(pitch * 3, per * pitch * 0.6);
      // Counter-clockwise seen from the top: down the left side, up the right.
      for (let i = 0; i < n; i++) {
        const left = i < per, j = left ? i : i - per;
        const y = left ? (j - (per - 1) / 2) * pitch : ((per - 1) / 2 - j) * pitch;
        pins.push(pin(i + 1, left ? -span / 2 : span / 2, y));
      }
      return pins;
    }
    case 'quad': {
      const per = Math.ceil(n / 4);
      const half = (s.span ? s.span / 2 : ((per - 1) / 2) * pitch + pitch * 1.5);
      for (let i = 0; i < n; i++) {
        const side = Math.floor(i / per), j = i % per, o = (j - (per - 1) / 2) * pitch;
        // left side top→bottom, bottom left→right, right bottom→top, top right→left
        const [dx, dy, w, h] = side === 0 ? [-half, o, padW, padH] : side === 1 ? [o, half, padH, padW] : side === 2 ? [half, -o, padW, padH] : [-o, -half, padH, padW];
        pins.push(pin(i + 1, dx, dy, w, h));
      }
      return pins;
    }
    case 'grid': {
      const rows = Math.max(1, Math.floor(s.rows || Math.ceil(Math.sqrt(n))));
      const cols = Math.max(1, Math.floor(s.cols || Math.ceil(n / rows)));
      const hole = Math.max(0, Math.floor(s.hole || 0));
      const r0 = Math.floor((rows - hole) / 2), c0 = Math.floor((cols - hole) / 2);
      for (let r = 0; r < rows; r++) {
        for (let c = 0; c < cols; c++) {
          if (hole && r >= r0 && r < r0 + hole && c >= c0 && c < c0 + hole) continue;
          pins.push({ number: `${bgaRowName(r)}${c + 1}`, dx: (c - (cols - 1) / 2) * pitch, dy: (r - (rows - 1) / 2) * pitch, w: padW, h: padW, shape: 'round' });
          if (pins.length >= 4000) return pins;
        }
      }
      return pins;
    }
  }
}

export type PresetRow = 'resistor' | 'capacitor' | 'inductor' | 'ferrite' | 'fuse' | 'diode' | 'sot' | 'ic' | 'bga';

export interface PartPreset {
  id: string;
  /** Shown in the preset list; a footprint name, not translated. */
  label: string;
  /** Group heading. */
  group: 'Chip' | 'Diode / transistor' | 'IC' | 'BGA';
  /** Row in the right-click menu, and what the choice in it is called. */
  row: PresetRow;
  size: string;
  /** Refdes prefix the next free name is made from. */
  prefix: string;
  spec: FootprintSpec;
  package: string;
}

const chip = (id: string, prefix: string, pkg: string, pitch: number, w: number, h: number): PartPreset =>
  ({ id: `${prefix}-${pkg}`, row: ({ R: 'resistor', C: 'capacitor', L: 'inductor', FB: 'ferrite', F: 'fuse' } as const)[prefix as 'R'], size: pkg, label: `${id} ${pkg}`, group: 'Chip', prefix, package: pkg, spec: { layout: 'row', count: 2, pitch, padW: w, padH: h } });

export const PRESETS: PartPreset[] = [
  chip('Resistor', 'R', '0201', 20, 11, 12), chip('Resistor', 'R', '0402', 36, 20, 22), chip('Resistor', 'R', '0603', 60, 32, 36), chip('Resistor', 'R', '0805', 76, 40, 52), chip('Resistor', 'R', '1206', 120, 44, 66),
  chip('Capacitor', 'C', '0201', 20, 11, 12), chip('Capacitor', 'C', '0402', 36, 20, 22), chip('Capacitor', 'C', '0603', 60, 32, 36), chip('Capacitor', 'C', '0805', 76, 40, 52), chip('Capacitor', 'C', '1206', 120, 44, 66),
  chip('Inductor', 'L', '0603', 60, 32, 36), chip('Inductor', 'L', '0805', 76, 40, 52), chip('Inductor', 'L', '1008', 90, 40, 80), chip('Inductor', 'L', '4x4mm', 130, 50, 140),
  chip('Ferrite bead', 'FB', '0402', 36, 20, 22), chip('Fuse', 'F', '0603', 60, 32, 36),
  { id: 'D-SOD323', row: 'diode', size: '323', label: 'Diode SOD-323', group: 'Diode / transistor', prefix: 'D', package: 'SOD-323', spec: { layout: 'row', count: 2, pitch: 90, padW: 24, padH: 20 } },
  { id: 'D-SOD523', row: 'diode', size: '523', label: 'Diode SOD-523', group: 'Diode / transistor', prefix: 'D', package: 'SOD-523', spec: { layout: 'row', count: 2, pitch: 55, padW: 18, padH: 16 } },
  { id: 'Q-SOT23', row: 'sot', size: '23', label: 'SOT-23', group: 'Diode / transistor', prefix: 'Q', package: 'SOT-23', spec: { layout: 'sot23', count: 3, pitch: 37, padW: 24, padH: 30, span: 90 } },
  { id: 'U-SOT23-5', row: 'sot', size: '23-5', label: 'SOT-23-5', group: 'Diode / transistor', prefix: 'IC', package: 'SOT-23-5', spec: { layout: 'sot23', count: 5, pitch: 37, padW: 22, padH: 40, span: 100 } },
  { id: 'U-SOT23-6', row: 'sot', size: '23-6', label: 'SOT-23-6', group: 'Diode / transistor', prefix: 'IC', package: 'SOT-23-6', spec: { layout: 'sot23', count: 6, pitch: 37, padW: 22, padH: 40, span: 100 } },
  { id: 'U-SOIC8', row: 'ic', size: 'SO-8', label: 'SOIC-8', group: 'IC', prefix: 'IC', package: 'SOIC-8', spec: { layout: 'dual', count: 8, pitch: 50, padW: 60, padH: 24, span: 210 } },
  { id: 'U-TSSOP14', row: 'ic', size: 'TSSOP-14', label: 'TSSOP-14', group: 'IC', prefix: 'IC', package: 'TSSOP-14', spec: { layout: 'dual', count: 14, pitch: 25.6, padW: 55, padH: 14, span: 230 } },
  { id: 'U-QFN16', row: 'ic', size: 'QFN-16', label: 'QFN-16 3×3', group: 'IC', prefix: 'IC', package: 'QFN-16', spec: { layout: 'quad', count: 16, pitch: 19.7, padW: 30, padH: 10, span: 115 } },
  { id: 'U-QFN32', row: 'ic', size: 'QFN-32', label: 'QFN-32 5×5', group: 'IC', prefix: 'IC', package: 'QFN-32', spec: { layout: 'quad', count: 32, pitch: 19.7, padW: 30, padH: 10, span: 190 } },
  { id: 'U-QFN48', row: 'ic', size: 'QFN-48', label: 'QFN-48 7×7', group: 'IC', prefix: 'IC', package: 'QFN-48', spec: { layout: 'quad', count: 48, pitch: 19.7, padW: 30, padH: 10, span: 270 } },
  { id: 'U-BGA', row: 'bga', size: '10 × 10', label: 'BGA rows × columns', group: 'BGA', prefix: 'IC', package: 'BGA', spec: { layout: 'grid', count: 0, rows: 10, cols: 10, pitch: 31.5, padW: 16, padH: 16 } },
];

export function presetById(id: string): PartPreset | undefined {
  return PRESETS.find(p => p.id === id);
}
