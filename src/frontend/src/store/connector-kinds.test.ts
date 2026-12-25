import { describe, expect, it } from 'vitest';
import { classifyConnector, isConnectorRef, kindFromName, looksLikeUsbC, type ConnectorGeometry } from './connector-kinds';

const g = (o: Partial<ConnectorGeometry>): ConnectorGeometry => ({ n: 10, rows: 1, perRow: 10, pitch: 0.5, spanL: 4.5, spanW: 0, bigPads: 0, drilled: 0, ...o });

describe('connector semantics', () => {
  it('a J designator is a connector, an IC prefix is not', () => {
    for (const r of ['J1', 'JDDRH', 'JUSB2', 'CN12', 'P3', 'X1', 'JP4']) expect(isConnectorRef(r), r).toBe(true);
    for (const r of ['U1', 'PU2001', 'PQ4002', 'PR5301', 'Q3', 'SW1', 'PC1']) expect(isConnectorRef(r), r).toBe(false);
  });
  it('keywords name the kind, digits included', () => {
    expect(kindFromName('JDDRH')).toBe('sodimm'); expect(kindFromName('JRJ45')).toBe('rj45'); expect(kindFromName('JM2_1')).toBe('m2');
    expect(kindFromName('JUC1')).toBe('usb-c'); expect(kindFromName('JUA3')).toBe('usb-a'); expect(kindFromName('JEDP1')).toBe('fpc');
    expect(kindFromName('JFAN2')).toBe('fan'); expect(kindFromName('JBATT1')).toBe('battery'); expect(kindFromName('CN12')).toBeNull();
  });
  it('a SODIMM socket is never a USB-C port, whatever the pads look like', () => {
    const sodimm = g({ n: 264, rows: 2, perRow: 132, pitch: 0.5, spanL: 68.8, spanW: 16.1, bigPads: 4 });
    expect(looksLikeUsbC(sodimm)).toBe(false);
    expect(classifyConnector('JDDRH', sodimm).kind).toBe('sodimm');
    expect(classifyConnector('CN7', sodimm).kind).toBe('sodimm'); // by pattern when the name says nothing
  });
  it('USB-C by pattern needs two short rows at 0.5 mm plus shell tabs', () => {
    expect(classifyConnector('CN3', g({ n: 28, rows: 2, perRow: 12, pitch: 0.5, spanL: 5.5, spanW: 1.2, bigPads: 4 })).kind).toBe('usb-c');
    expect(classifyConnector('CN3', g({ n: 52, rows: 2, perRow: 26, pitch: 0.5, spanL: 12.5, spanW: 1.0, bigPads: 2 })).kind).not.toBe('usb-c'); // eDP
  });
  it('a named kind with an impossible pin count falls back to the pattern', () => {
    expect(classifyConnector('JDDR1', g({ n: 12, rows: 1, perRow: 12, pitch: 1.0, spanL: 11 })).kind).toBe('wire');
  });
  it('an unknown J part becomes a generic connector, never an IC family', () => {
    const r = classifyConnector('J9', g({ n: 79, rows: 4, perRow: 20, pitch: 0.65, spanL: 44, spanW: 3 }));
    expect(r.kind).toBe('generic'); expect(r.L).toBeGreaterThan(44);
  });
  it('reads the kind from a separator after the prefix or from the description', () => {
    expect(kindFromName('J_LCD')).toBe('fpc');
    expect(classifyConnector('CN5402', g({ n: 29, rows: 1, perRow: 25, pitch: 0.5, spanL: 12 }), 'CONNECTOR, FFC/FPC (LIF) 25P').kind).toBe('fpc');
    expect(classifyConnector('J5203', g({ n: 3, rows: 2, perRow: 2, pitch: 2, spanL: 2.2 }), 'COAXIAL CONNECTOR (SMT TYPE)').kind).toBe('coax');
  });
  it('a console\'s 0.8 mm wire connector is flat, a 2 mm one is not', () => {
    expect(classifyConnector('J_SPK', g({ n: 4, rows: 3, perRow: 2, pitch: 3.4, spanL: 3.4, spanW: 1.9, near: 0.86 })).H).toBeLessThan(2);
    expect(classifyConnector('JSPK1', g({ n: 4, rows: 1, perRow: 4, pitch: 2, spanL: 6, near: 2 })).H).toBeGreaterThan(3);
  });
  it('a word that does not fit the pads gives a plain body, not that kind\'s', () => {
    const fan = classifyConnector('J_FAN', g({ n: 11, rows: 2, perRow: 6, pitch: 0.6, spanL: 3, spanW: 2.6 }));
    expect(fan.kind).toBe('generic'); expect(fan.H).toBeLessThan(2);
  });
  it('card-edge fingers (one line at 1 mm) draw no body, a two-row slot stays a slot', () => {
    const e = classifyConnector('CN1', g({ n: 164, rows: 1, perRow: 82, pitch: 1.0, spanL: 83, spanW: 0 }));
    expect(e.kind).toBe('edge'); expect(e.L).toBe(0);
    expect(classifyConnector('JPCIE1', g({ n: 164, rows: 2, perRow: 82, pitch: 1.0, spanL: 83, spanW: 2.5 })).kind).not.toBe('edge');
  });
});
