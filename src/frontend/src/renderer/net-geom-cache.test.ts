import { describe, it, expect } from 'vitest';
import { Graphics } from 'pixi.js';
import { NetGeomCache, objectId } from './net-geom-cache';

describe('NetGeomCache', () => {
  it('asks for a drawing only when the key is new', () => {
    const c = new NetGeomCache(2);
    const top = new Graphics(), bot = new Graphics();
    expect(c.acquire('a', top, bot)).toBe(true);
    top.rect(0, 0, 1, 1).fill(0xffffff);
    const ctxA = top.context;
    expect(c.acquire('a', top, bot)).toBe(false);
    expect(top.context).toBe(ctxA);
  });

  it('puts a kept drawing back instead of rebuilding it', () => {
    const c = new NetGeomCache(3);
    const top = new Graphics(), bot = new Graphics();
    c.acquire('a', top, bot);
    top.rect(0, 0, 1, 1).fill(0xffffff);
    const ctxA = top.context;
    expect(c.acquire('b', top, bot)).toBe(true);
    expect(top.context).not.toBe(ctxA);
    expect(c.acquire('a', top, bot)).toBe(false);
    expect(top.context).toBe(ctxA);
    expect(ctxA.instructions.length).toBe(1);
  });

  it('frees the least recently used drawing past its capacity, never the shown one', () => {
    const c = new NetGeomCache(2);
    const top = new Graphics(), bot = new Graphics();
    c.acquire('a', top, bot); const ctxA = top.context;
    c.acquire('b', top, bot); const ctxB = top.context;
    c.acquire('a', top, bot);           // a is now the most recent
    c.acquire('c', top, bot);           // evicts b
    expect(ctxB.destroyed).toBe(true);
    expect(ctxA.destroyed).toBe(false);
    expect(c.size).toBe(2);
  });

  it('reset shows nothing but keeps drawings; clear frees them', () => {
    const c = new NetGeomCache(3);
    const top = new Graphics(), bot = new Graphics();
    c.acquire('a', top, bot);
    top.rect(0, 0, 1, 1).fill(0xffffff);
    const ctxA = top.context;
    c.reset(top, bot);
    expect(c.key).toBeNull();
    expect(top.context).not.toBe(ctxA);
    expect(top.context.instructions.length).toBe(0);
    expect(c.acquire('a', top, bot)).toBe(false);
    expect(top.context).toBe(ctxA);
    c.clear(top, bot);
    expect(ctxA.destroyed).toBe(true);
    expect(c.size).toBe(0);
    expect(c.acquire('a', top, bot)).toBe(true);
  });

  it('gives an object the same id every time', () => {
    const a = {}, b = {};
    expect(objectId(a)).toBe(objectId(a));
    expect(objectId(a)).not.toBe(objectId(b));
    expect(objectId(null)).toBe(0);
  });
});
