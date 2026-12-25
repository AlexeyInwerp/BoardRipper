import { describe, it, expect } from 'vitest';
import * as THREE from 'three';
import type { Pin } from '../parsers/types';
import { estimatePart } from '../store/package-estimate';
import { PACKAGES } from '../store/cpu-packages';
import { buildPackage, buildPartModel } from './part-models';

const MM = 1 / 0.0254;
const pin = (n: number, x: number, y: number, w: number, h: number): Pin =>
  ({ name: String(n), number: String(n), position: { x: x * MM, y: y * MM }, radius: Math.min(w, h) / 2 * MM, side: 'top', net: 'N' + n, padWidth: w * MM, padHeight: h * MM }) as Pin;
const size = (name: string, pins: Pin[]) => {
  const xs = pins.map(p => p.position.x), ys = pins.map(p => p.position.y);
  const est = estimatePart({ name, side: 'top', type: 'smd', origin: pins[0].position, pins, bounds: { minX: Math.min(...xs), minY: Math.min(...ys), maxX: Math.max(...xs), maxY: Math.max(...ys) } }, { usePackage: false });
  const s = new THREE.Box3().setFromObject(buildPartModel(est)!).getSize(new THREE.Vector3());
  return { est, x: s.x, z: s.z };
};

describe('connector contacts', () => {
  it('two rows of pads are two rows of contacts, none past the body', () => {
    // the rail connector of a Switch: 6 + 5 pads at 0.6 mm, 3 mm apart
    const pins = Array.from({ length: 11 }, (_, i) => pin(i + 1, (i % 6) * 0.6, i < 6 ? 0 : 3.07, 0.23, 0.61));
    const m = size('J_RAIL', pins);
    expect(m.est.family).toBe('conn');
    expect(m.x).toBeLessThanOrEqual(m.est.L + 0.01);
    expect(m.z).toBeGreaterThan(m.est.W + 1); // on both sides
  });
  it('a named wire connector is measured by its contact row, not by its tabs', () => {
    const pins = [pin(1, 0, 0, 1, 1.5), pin(2, 3.46, 0, 1, 1.5), pin(3, 1.35, -1.9, 0.43, 0.97), pin(4, 2.16, -1.9, 0.43, 0.97)];
    const m = size('J_SPK_L', pins);
    expect(m.est.size).toBe('wire 0.8'); expect(m.est.p.n).toBe(2);
    expect(m.x).toBeLessThan(3.6);
  });
});

describe('packages with a lid', () => {
  for (const s of PACKAGES.filter(p => p.lid)) it(`${s.id} is drawn no larger than its body`, () => {
    const g = new THREE.Group(); buildPackage(g, s);
    const v = new THREE.Box3().setFromObject(g).getSize(new THREE.Vector3());
    expect(v.x).toBeLessThanOrEqual(s.body.L + 0.01); expect(v.z).toBeLessThanOrEqual(s.body.W + 0.01);
  });
});
