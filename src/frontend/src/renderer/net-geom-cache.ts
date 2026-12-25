import { GraphicsContext, type Graphics } from 'pixi.js';

/** A pair of drawings: one for the top root, one for the butterfly bottom. */
interface Entry { top: GraphicsContext; bot: GraphicsContext }

/**
 * Keeps the lit-net drawings that renderSelection builds, keyed by what they
 * depend on, so a redraw that does not change them costs nothing.
 *
 * PixiJS turns a Graphics' shapes into triangles on the first render after
 * any change to its context. A lit GND on a big board is 35 000–200 000
 * shapes; rebuilding them on every rotate, side switch or pin click made each
 * of those actions stall for 0.2–7 s (measured 2026-12-25). Assigning a kept
 * context back to the Graphics reuses its triangles and GPU buffers.
 *
 * Contexts are owned here, never by the Graphics: nothing else may `clear()`
 * the two target Graphics, or a cached drawing would be emptied in place.
 */
export class NetGeomCache {
  private entries = new Map<string, Entry>();
  private currentKey: string | null = null;

  private readonly capacity: number;
  constructor(capacity: number) { this.capacity = capacity; }

  /** The key of the drawing the targets show now, or null after a reset. */
  get key(): string | null { return this.currentKey; }

  /**
   * Show the drawing for `key` on the two targets. Returns true when the
   * drawing is new and empty — the caller must draw it now; false when the
   * targets already show it, or a kept drawing was put back.
   */
  acquire(key: string, top: Graphics, bot: Graphics): boolean {
    if (key === this.currentKey) return false;
    const hit = this.entries.get(key);
    if (hit) {
      // Most recently used last.
      this.entries.delete(key);
      this.entries.set(key, hit);
      top.context = hit.top;
      bot.context = hit.bot;
      this.currentKey = key;
      return false;
    }
    const entry: Entry = { top: new GraphicsContext(), bot: new GraphicsContext() };
    this.entries.set(key, entry);
    top.context = entry.top;
    bot.context = entry.bot;
    this.currentKey = key;
    this.evict();
    return true;
  }

  /** Show nothing and forget which drawing was current; kept drawings stay
   *  for a later `acquire`. */
  reset(top: Graphics, bot: Graphics): void {
    this.showEmpty(top, bot);
    this.currentKey = null;
  }

  /** Free every kept drawing. The targets are left showing an empty one. */
  clear(top: Graphics, bot: Graphics): void {
    this.showEmpty(top, bot);
    for (const e of this.entries.values()) { e.top.destroy(); e.bot.destroy(); }
    this.entries.clear();
    this.currentKey = null;
  }

  get size(): number { return this.entries.size; }

  private empty: Entry | null = null;
  private showEmpty(top: Graphics, bot: Graphics): void {
    if (!this.empty || this.empty.top.destroyed || this.empty.bot.destroyed) {
      this.empty = { top: new GraphicsContext(), bot: new GraphicsContext() };
    }
    top.context = this.empty.top;
    bot.context = this.empty.bot;
  }

  private evict(): void {
    for (const [k, e] of this.entries) {
      if (this.entries.size <= this.capacity) break;
      if (k === this.currentKey) continue;
      this.entries.delete(k);
      e.top.destroy();
      e.bot.destroy();
    }
  }
}

/** Stable small ids for objects, so a cache key can name "this board" or
 *  "this scene" without holding them. */
const ids = new WeakMap<object, number>();
let nextId = 1;
export function objectId(o: object | null | undefined): number {
  if (!o) return 0;
  let id = ids.get(o);
  if (id === undefined) { id = nextId++; ids.set(o, id); }
  return id;
}
