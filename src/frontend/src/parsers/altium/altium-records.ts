/**
 * Altium record-stream decoders.
 *
 *   Lookup tables (consumed by every other decoder):
 *     - Nets6/Data         — net index → net name (text property-bag)
 *     - Classes6/Data      — class name + kind + member list (text property-bag)
 *     - WideStrings6/Data  — non-ASCII string pool (binary, version-dependent)
 *
 *   Geometry/metadata (P1 subset):
 *     - Board6/Data        — origin + layer stackup + board name (text property-bag)
 *     - Components6/Data   — component instances (text property-bag)
 *     - Pads6/Data         — pin pads + through-hole pads (binary records)
 *
 * Port from KiCad: pcbnew/pcb_io/altium/altium_parser_pcb.cpp ::
 *   ParseNets6Data, ParseClasses6Data, ParseWideStrings6Data,
 *   ParseBoard6Data, ParseComponents6Data, ParsePads6Data
 */

import type {
  ABoard6,
  AComponent6,
  ANet6,
  AClass6,
  APad6,
  ATrack6,
  AVia6,
  AArc6,
  AFill6,
  ARegion6,
  AWideStringTable,
  AComponentParams,
} from './altium-types';
import { AltiumStream } from './altium-stream';
import { ALTIUM_LAYER } from './altium-layers';
import { log } from '../../store/log-store';
import {
  iterateRecords,
  parsePropBagText,
  readPropBool,
  readPropFloat,
  readPropInt,
  readPropString,
} from './altium-props';
import { parseAltiumLayerName } from './altium-layers';

/**
 * Nets6/Data — property-bag text. Net index = record order (0-based);
 * the bare NAME field is the only thing P1 needs.
 */
export function parseNets6(buf: Uint8Array): ANet6[] {
  const out: ANet6[] = [];
  for (const props of iterateRecords(buf)) {
    out.push({ name: readPropString(props, 'NAME', '') });
  }
  return out;
}

/**
 * Classes6/Data — property-bag text. KIND values: 0=NET, 1=PAD, 2=COMPONENT.
 * Member names live under M0, M1, M2 ... keys (contiguous from 0).
 */
export function parseClasses6(buf: Uint8Array): AClass6[] {
  const out: AClass6[] = [];
  for (const props of iterateRecords(buf)) {
    const kindRaw = readPropString(props, 'KIND', '0');
    let kind: AClass6['kind'] = 'OTHER';
    switch (kindRaw) {
      case '0':
        kind = 'NET';
        break;
      case '1':
        kind = 'PAD';
        break;
      case '2':
        kind = 'COMPONENT';
        break;
    }
    const memberNames: string[] = [];
    let i = 0;
    while (true) {
      const key = `M${i}`;
      if (!props.has(key)) break;
      memberNames.push(props.get(key) ?? '');
      i++;
    }
    out.push({
      name: readPropString(props, 'NAME', ''),
      kind,
      memberNames,
    });
  }
  return out;
}

/**
 * Board6/Data is property-bag text. Unlike other text streams it is *not*
 * length-prefixed by record — the whole stream is one big property bag.
 * Some files prepend a uint32 length wrapper; detect by checking whether
 * the first 4 bytes form a length matching the rest of the stream.
 *
 * Port from: altium_parser_pcb.cpp :: ParseBoard6Data
 */
export function parseBoard6(buf: Uint8Array): ABoard6 {
  let offset = 0;
  if (buf.length >= 4) {
    const len = new DataView(buf.buffer, buf.byteOffset, 4).getUint32(0, true);
    if (len > 0 && len + 4 === buf.length) offset = 4;
  }
  const text = new TextDecoder('utf-8').decode(buf.subarray(offset));
  const props = parsePropBagText(text);

  const layerNames: string[] = [];
  for (let i = 1; i <= 82; i++) {
    layerNames.push(readPropString(props, `LAYER${i}NAME`, ''));
  }
  while (layerNames.length > 0 && layerNames[layerNames.length - 1] === '') layerNames.pop();

  return {
    name: readPropString(props, 'BOARDDESCRIPTION', ''),
    originX: readPropInt(props, 'ORIGINX', 0),
    originY: readPropInt(props, 'ORIGINY', 0),
    layerNames,
    formatVersion: readPropString(props, 'VERSION', ''),
  };
}

/**
 * WideStrings6/Data — binary string pool. KiCad reads it as a sequence of
 * (uint32 index, uint32 byteLength, utf16le bytes) tuples; layout has minor
 * version drift across Altium releases. We accept a malformed tail by
 * stopping early — the P1 assembler only needs lookup-not-found tolerance.
 */
export function parseWideStrings6(buf: Uint8Array): AWideStringTable {
  const s = new AltiumStream(buf);
  const map = new Map<number, string>();
  const utf16 = new TextDecoder('utf-16le');
  while (s.remaining() >= 8) {
    const idx = s.readUint32();
    const len = s.readUint32();
    if (len > s.remaining()) break;
    const bytes = s.slice(len);
    map.set(idx, utf16.decode(bytes));
  }
  return {
    byIndex(idx: number): string {
      return map.get(idx) ?? '';
    },
  };
}

/** A text property, from its `UNICODE__<KEY>` twin when present: the plain
 *  value is 8-bit and loses characters like `±`, the twin lists UTF-16 code
 *  units as comma-separated decimals. */
function unicodeProp(props: Map<string, string>, key: string): string {
  const codes = readPropString(props, `UNICODE__${key}`, '');
  if (codes) {
    const units = codes.split(',').map(Number);
    if (units.length > 0 && units.every(n => Number.isInteger(n) && n >= 0 && n <= 0xffff)) {
      return String.fromCharCode(...units).trim();
    }
  }
  return readPropString(props, key, '').trim();
}

function optionalStrings<T extends Record<string, string>>(o: T): Partial<T> {
  const out: Partial<T> = {};
  for (const k of Object.keys(o) as Array<keyof T>) if (o[k]) out[k] = o[k];
  return out;
}

/** HEIGHT is a length with its unit (`39.3701mil`, `1mm`). */
function heightProp(v: string): { heightMils?: number } {
  const m = /^\s*([-+]?[\d.]+(?:e[-+]?\d+)?)\s*(mil|mm)?\s*$/i.exec(v);
  if (!m) return {};
  const n = parseFloat(m[1]) * ((m[2] ?? 'mil').toLowerCase() === 'mm' ? 1000 / 25.4 : 1);
  return Number.isFinite(n) && n > 0 ? { heightMils: Math.round(n * 1000) / 1000 } : {};
}

/**
 * Texts6/Data — the comment strings, i.e. each component's value as placed.
 * Record type 5, two subrecords: properties, then a legacy 8-bit string.
 * Offsets follow KiCad's ATEXT6: component index u16 at 7, `isComment` at
 * 40 (only in property blocks of ≥ 123 bytes), wide-string index u32 at 115.
 * A special string (`.Comment`) is an unresolved reference and is skipped.
 */
export function parseTexts6Comments(buf: Uint8Array, wide: AWideStringTable): Map<number, string> {
  const out = new Map<number, string>();
  const s = new AltiumStream(buf);
  const latin1 = new TextDecoder('latin1');
  while (s.remaining() >= 9) {
    if (s.readUint8() !== 5) break;
    const len1 = s.readUint32();
    if (len1 > s.remaining()) break;
    const p = new AltiumStream(s.slice(len1));
    if (s.remaining() < 4) break;
    const len2 = s.readUint32();
    if (len2 > s.remaining()) break;
    const legacy = s.slice(len2);
    if (len1 < 123) continue;
    p.skip(7);
    const component = p.readUint16();
    p.skip(40 - 9);
    const isComment = p.readUint8() !== 0;
    if (!isComment || component === 0xffff) continue;
    p.skip(115 - 41);
    const wideIdx = p.readUint32();
    let text = wide.byIndex(wideIdx);
    if (!text && legacy.length > 0) text = latin1.decode(legacy.subarray(1, 1 + legacy[0]));
    text = text.replace(/\0+$/, '').replace(/\r\n/g, ' ').trim();
    if (text && !text.startsWith('.') && !out.has(component)) out.set(component, text);
  }
  return out;
}

/**
 * Components6/Data is property-bag text. Each record (one per component) has:
 *   RECORD=1
 *   LAYER=TOP|BOTTOM|…
 *   X=<altium-units>, Y=<altium-units>
 *   ROTATION=<deg>
 *   SOURCEDESIGNATOR=<refdes>
 *   PATTERN=<footprint>, COMPONENT=<lib-name>
 *   COMPONENTDESCRIPTION=<free-text>, LOCKED=TRUE|FALSE
 *
 * Port from: altium_parser_pcb.cpp :: ParseComponents6Data
 */
export function parseComponents6(buf: Uint8Array): AComponent6[] {
  const out: AComponent6[] = [];
  for (const props of iterateRecords(buf)) {
    out.push({
      designator: readPropString(props, 'SOURCEDESIGNATOR', readPropString(props, 'NAME', '')),
      pattern: readPropString(props, 'PATTERN', ''),
      componentName: readPropString(props, 'COMPONENT', ''),
      description: readPropString(props, 'COMPONENTDESCRIPTION', ''),
      ...optionalStrings({
        sourceDescription: unicodeProp(props, 'SOURCEDESCRIPTION'),
        libReference: readPropString(props, 'SOURCELIBREFERENCE', '').trim(),
        sheet: readPropString(props, 'SOURCEHIERARCHICALPATH', '').trim(),
      }),
      ...heightProp(readPropString(props, 'HEIGHT', '')),
      layer: parseAltiumLayerName(readPropString(props, 'LAYER', 'TOP')),
      x: readPropInt(props, 'X', 0),
      y: readPropInt(props, 'Y', 0),
      rotation: readPropFloat(props, 'ROTATION', 0),
      locked: readPropBool(props, 'LOCKED', false),
      uniqueId: readPropString(props, 'UNIQUEID', ''),
    });
  }
  return out;
}

/**
 * PrimitiveParameters/Data — a component's schematic parameters
 * (Manufacturer, Part number, Tolerance, …), carried over from the
 * schematic. Not read by KiCad; layout established from Altium Designer
 * files (IvanLev/BoardRipper 61de44b7). Length-prefixed property-bag
 * records, in runs:
 *
 *   |PRIMITIVEID=<uid>|ID=Component#<n>|APPURTENANCE=Footprint|VARIANTGUID=Footprint|COUNT=0
 *   |PRIMITIVEID=<uid>|ID=Component#<n>|APPURTENANCE=System|VARIANTGUID=System|COUNT=0
 *   |PRIMITIVEID=<uid>|ID=Component#<n>|VARIANTGUID=|COUNT=<k>
 *   |NAME=<name>|VALUE=<value>|ISIMPORTED=TRUE        ← k of these
 *
 * A header is followed by COUNT parameter records. `<n>` is the component's
 * index in Components6 record order and `<uid>` its UNIQUEID (both held for
 * every component on the boards this was checked on: 22/22 and 116/116).
 * Only the base block — empty VARIANTGUID, no APPURTENANCE — is kept; an
 * assembly variant's block carries that variant's GUID and is skipped.
 */
export function parsePrimitiveParameters6(buf: Uint8Array): AComponentParams[] {
  const out: AComponentParams[] = [];
  let current: AComponentParams | null = null;
  let remaining = 0;
  for (const props of iterateRecords(buf)) {
    if (props.has('ID')) {
      remaining = readPropInt(props, 'COUNT', 0);
      const id = readPropString(props, 'ID', '');
      const isBase = !props.has('APPURTENANCE') && readPropString(props, 'VARIANTGUID', '') === '';
      const m = /^Component#(\d+)$/.exec(id);
      if (isBase && (m || props.has('PRIMITIVEID'))) {
        current = {
          componentIndex: m ? parseInt(m[1], 10) : -1,
          primitiveId: readPropString(props, 'PRIMITIVEID', ''),
          params: new Map(),
        };
        out.push(current);
      } else {
        current = null;
      }
      continue;
    }
    if (remaining > 0) {
      remaining--;
      if (current && props.has('NAME')) {
        current.params.set(readPropString(props, 'NAME', ''), readPropString(props, 'VALUE', ''));
      }
    }
  }
  return out;
}

/**
 * Pads6/Data is a binary stream of length-prefixed records. Each record is:
 *
 *   uint8  recordType (must be 2 = PAD)
 *   --- Subrecord 1 (name) ---
 *   uint32 len1
 *   uint8  nameLen, name[nameLen]                           // ReadWxString = short-pascal
 *   (any trailing bytes inside len1 are skipped)
 *   --- Subrecord 2,3,4 (each: uint32 length + body, all skipped) ---
 *   --- Subrecord 5 (pad geometry, ≥110 bytes) ---
 *   uint32 len5  (≥110; layout has version-conditional tail)
 *   uint8  layer_v6
 *   uint8  flags1, uint8 flags2
 *   uint16 net,  skip(2)
 *   uint16 component, skip(4)                               // pos 13 within body
 *   int32  posX,  int32 posY                                // raw Altium units (no Y-flip; assembler does it)
 *   int32  topX,  int32 topY                                // size
 *   int32  midX,  int32 midY                                // unused in P1
 *   int32  botX,  int32 botY                                // unused in P1
 *   int32  holeSize                                         // pos 49
 *   uint8  topShape, uint8 midShape, uint8 botShape
 *   f64    direction (degrees)
 *   uint8  plated, skip(1)
 *   uint8  padmode, skip(23)
 *   int32  pastemaskManual, int32 soldermaskManual
 *   skip(7)
 *   uint8  pastemaskMode, uint8 soldermaskMode, skip(3)     // pos 106
 *   (version tail: holerotation, tolayer/fromlayer, pad-to-die …
 *    — we skip to end of subrecord via len5)
 *   --- Subrecord 6 (optional size+shape table, ≥596 bytes, skipped) ---
 *   uint32 len6 + body
 *
 * Port from: altium_parser_pcb.cpp :: APAD6::APAD6 (lines 920-1089).
 */
export function parsePads6(buf: Uint8Array): APad6[] {
  const s = new AltiumStream(buf);
  const out: APad6[] = [];
  const PAD_RECORD = 2;

  while (!s.eof()) {
    const recordType = s.readUint8();
    if (recordType !== PAD_RECORD) {
      log.parser.warn(`Pads6: unexpected record type ${recordType} at pos ${s.pos - 1}, stopping`);
      break;
    }

    // Subrecord 1 — name (ReadWxString = uint8 length + bytes), wrapped in uint32.
    const len1 = s.readUint32();
    const sub1End = s.pos + len1;
    let name = '';
    if (len1 >= 1 && len1 <= s.remaining()) {
      const nameByteLen = s.readUint8();
      if (nameByteLen <= s.remaining()) {
        name = new TextDecoder('latin1').decode(s.slice(nameByteLen));
      }
    }
    s.pos = sub1End;

    // Subrecords 2, 3, 4 — skipped entirely.
    for (let i = 0; i < 3; i++) {
      if (s.remaining() < 4) break;
      const subLen = s.readUint32();
      s.pos += subLen;
    }

    // Subrecord 5 — pad geometry (≥110 bytes).
    if (s.remaining() < 4) break;
    const len5 = s.readUint32();
    const sub5End = s.pos + len5;
    if (len5 < 110 || sub5End > buf.byteLength) {
      log.parser.warn(`Pads6: subrecord5 length ${len5} too small or out of bounds at pos ${s.pos}`);
      break;
    }

    const layer = s.readUint8();                                  // +1
    s.skip(2);                                                    // +2  flags1, flags2
    const netIndex = s.readInt16();                               // +2
    s.skip(2);                                                    // +2  padding
    const componentIndex = s.readInt16();                         // +2
    s.skip(4);                                                    // +4  padding  -> pos 13 within sub5
    const x = s.readInt32();                                      // +4
    const y = s.readInt32();                                      // +4  raw Altium Y (assembler flips)
    const xsize = s.readInt32();                                  // +4
    const ysize = s.readInt32();                                  // +4
    s.skip(4 * 4);                                                // +16 mid + bot sizes (4 int32)
    const holeSize = s.readInt32();                               // +4  -> pos 49
    const topShape = s.readUint8();                               // +1
    s.skip(2);                                                    // +2  mid + bot shape
    const rotation = s.readFloat64();                             // +8  pad rotation (degrees)
    // remainder of subrecord 5 (plated, padmode, masks, version tail) — skip.
    s.pos = sub5End;

    // Subrecord 6 — optional size-and-shape table, skipped.
    if (s.remaining() >= 4) {
      const len6 = s.readUint32();
      s.pos += len6;
    }

    out.push({
      name,
      componentIndex,
      netIndex,
      layer,
      x,
      y,
      xsize: Math.max(0, xsize),
      ysize: Math.max(0, ysize),
      topShape,
      holeSize,
      rotation,
      isThroughHole: layer === ALTIUM_LAYER.MULTI_LAYER,
    });
  }

  return out;
}

/**
 * Generic walker for single-subrecord binary streams (tracks, vias, arcs, fills).
 * Each record is `u8 recordType + u32 subrecordLen + body`. Caller validates
 * the expected recordType and reads from the body via a sub-cursor.
 */
function* iterateSingleSubrecord(
  buf: Uint8Array,
  expectedRecordType: number,
): Generator<{ body: AltiumStream; bodyLen: number }> {
  const s = new AltiumStream(buf);
  while (!s.eof()) {
    const recordType = s.readUint8();
    if (recordType !== expectedRecordType) {
      log.parser.warn(`altium: unexpected record type ${recordType} (expected ${expectedRecordType}); halting walk`);
      return;
    }
    const bodyLen = s.readUint32();
    if (bodyLen > s.remaining()) return;
    const bodyBytes = s.slice(bodyLen);
    yield { body: new AltiumStream(bodyBytes), bodyLen };
  }
}

/**
 * Tracks6/Data — line segments on a copper or non-copper layer.
 * recordType = 4. KiCad ParseTracks6Data.
 */
export function parseTracks6(buf: Uint8Array): ATrack6[] {
  const out: ATrack6[] = [];
  for (const { body } of iterateSingleSubrecord(buf, 4)) {
    const layer = body.readUint8();
    body.skip(2); // flags1, flags2
    const netIndex = body.readInt16();
    body.skip(2); // polygon index
    const componentIndex = body.readInt16();
    body.skip(4);
    const startX = body.readInt32();
    const startY = body.readInt32();
    const endX = body.readInt32();
    const endY = body.readInt32();
    const width = body.readInt32();
    out.push({ layer, netIndex, componentIndex, startX, startY, endX, endY, width });
  }
  return out;
}

/**
 * Vias6/Data — drilled connections. recordType = 3. KiCad ParseVias6Data.
 */
export function parseVias6(buf: Uint8Array): AVia6[] {
  const out: AVia6[] = [];
  for (const { body } of iterateSingleSubrecord(buf, 3)) {
    body.skip(1);
    body.skip(2); // flags1 + flags2
    const netIndex = body.readInt16();
    body.skip(8);
    const x = body.readInt32();
    const y = body.readInt32();
    const diameter = body.readInt32();
    const holeSize = body.readInt32();
    const layerStart = body.readUint8();
    const layerEnd = body.readUint8();
    out.push({ netIndex, x, y, diameter, holeSize, layerStart, layerEnd });
  }
  return out;
}

/**
 * Arcs6/Data — arc segments. recordType = 1. KiCad ParseArcs6Data.
 * Caller tessellates to line segments (see altium-assembler).
 */
export function parseArcs6(buf: Uint8Array): AArc6[] {
  const out: AArc6[] = [];
  for (const { body } of iterateSingleSubrecord(buf, 1)) {
    const layer = body.readUint8();
    body.skip(2); // flags1, flags2
    const netIndex = body.readInt16();
    body.skip(2); // polygon
    const componentIndex = body.readInt16();
    body.skip(4);
    const centerX = body.readInt32();
    const centerY = body.readInt32();
    const radius = body.readInt32();
    const startAngle = body.readFloat64();
    const endAngle = body.readFloat64();
    const width = body.readInt32();
    out.push({ layer, netIndex, componentIndex, centerX, centerY, radius, startAngle, endAngle, width });
  }
  return out;
}

/**
 * Fills6/Data — rotatable copper fill rectangles. recordType = 6.
 * KiCad ParseFills6Data. Two corner points + rotation angle.
 */
export function parseFills6(buf: Uint8Array): AFill6[] {
  const out: AFill6[] = [];
  for (const { body } of iterateSingleSubrecord(buf, 6)) {
    const layer = body.readUint8();
    body.skip(2); // flags1, flags2
    const netIndex = body.readInt16();
    body.skip(2);
    const componentIndex = body.readInt16();
    body.skip(4);
    const x1 = body.readInt32();
    const y1 = body.readInt32();
    const x2 = body.readInt32();
    const y2 = body.readInt32();
    const rotation = body.readFloat64();
    out.push({ layer, netIndex, componentIndex, x1, y1, x2, y2, rotation });
  }
  return out;
}

/**
 * Regions6/Data (and ShapeBasedRegions6/Data) — copper-pour polygons.
 * recordType = 11. KiCad ParseRegions6Data / ParseShapeBasedRegions6Data;
 * one decoder for both. The vertex encoding is a property of the **stream**,
 * never of the record: KiCad constructs AREGION6(reader, false) for Regions6
 * and AREGION6(reader, true) for ShapeBasedRegions6. A Regions6 record with
 * ISSHAPEBASED=TRUE or KIND=1 (polygon cutout) still has plain f64 vertices —
 * reading those as extended overran the record and threw, which failed the
 * whole file (Shuriken_PDB.PcbDoc: 4 cutouts + 2 shape-based in Regions6).
 *
 * Layout (after the type byte + subrecord length):
 *   u8  layer
 *   u8  flags1 / u8 flags2
 *   u16 net
 *   u16 polygon
 *   u16 component
 *   skip 5
 *   u16 holecount
 *   skip 2
 *   ReadProperties() — KEY=VALUE| text with ISSHAPEBASED, KIND, etc.
 *   u32 num_outline_vertices
 *   (extended-vertex layout iff the stream is ShapeBasedRegions6)
 *     per vertex: u8 isRound + i32×4 (pos.x, pos.y, center.x, center.y) + i32 radius + f64×2 angles
 *     (vertex count is bumped by 1 in this branch — closing vertex included)
 *   else:
 *     per vertex: f64 x, f64 y  (NOTE: f64, not i32)
 *   then `holecount` hole loops:
 *     u32 num_hole_vertices, per vertex f64 x + f64 y
 */
export function parseRegions6(buf: Uint8Array, extended = false): ARegion6[] {
  const out: ARegion6[] = [];
  for (const { body, bodyLen } of iterateSingleSubrecord(buf, 11)) {
    if (bodyLen < 22) continue; // fixed header + prop-bag length
    const layer = body.readUint8();
    body.skip(2); // flags1, flags2
    const netIndex = body.readInt16();
    body.skip(2); // polygon index
    const componentIndex = body.readInt16();
    body.skip(5);
    const holeCount = body.readUint16();
    body.skip(2);

    // Property bag — uint32 length prefix followed by `len` bytes of ASCII KEY=VALUE|...
    const propLen = body.readUint32();
    if (propLen > body.remaining()) {
      log.parser.warn(`altium: Regions6 prop-bag length ${propLen} > remaining ${body.remaining()}; skipping record`);
      continue;
    }
    const propBytes = body.slice(propLen);
    const propText = new TextDecoder('utf-8', { fatal: false }).decode(propBytes).replace(/\0+$/, '');
    const props = parsePropBagText(propText);
    // KIND 1 = polygon cutout; a board cutout is KIND 0 + ISBOARDCUTOUT=TRUE
    // (KiCad), mapped here to the internal 5 the assembler already skips.
    const REGION_KIND_BOARD_CUTOUT = 5;
    const kind = readPropBool(props, 'ISBOARDCUTOUT', false) ? REGION_KIND_BOARD_CUTOUT : readPropInt(props, 'KIND', 0);
    const isShapeBased = readPropBool(props, 'ISSHAPEBASED', false);

    if (body.remaining() < 4) continue;
    let numOutline = body.readUint32();
    if (extended) numOutline += 1; // closing vertex
    const VERTEX_BYTES = extended ? 1 + 4 * 5 + 8 * 2 : 16;
    if (numOutline * VERTEX_BYTES > body.remaining()) {
      log.parser.warn(`altium: region with ${numOutline} vertices does not fit its record (${body.remaining()} bytes left); skipping it`);
      continue;
    }

    const vertices: { x: number; y: number }[] = [];
    for (let i = 0; i < numOutline; i++) {
      if (extended) {
        body.readUint8();                 // isRound (ignored — straight-line approximation only)
        const x = body.readInt32();
        const y = body.readInt32();
        body.skip(4 + 4);                 // center.x, center.y
        body.skip(4);                     // radius
        body.skip(8 + 8);                 // angle1, angle2
        vertices.push({ x, y });
      } else {
        const x = body.readFloat64();
        const y = body.readFloat64();
        vertices.push({ x, y });
      }
    }

    const holes: { x: number; y: number }[][] = [];
    for (let h = 0; h < holeCount; h++) {
      if (body.remaining() < 4) break;
      const numHole = body.readUint32();
      const holePts: { x: number; y: number }[] = [];
      for (let i = 0; i < numHole && body.remaining() >= 16; i++) {
        const x = body.readFloat64();
        const y = body.readFloat64();
        holePts.push({ x, y });
      }
      if (holePts.length > 0) holes.push(holePts);
    }

    out.push({ layer, netIndex, componentIndex, vertices, holes, kind, isShapeBased });
  }
  return out;
}
