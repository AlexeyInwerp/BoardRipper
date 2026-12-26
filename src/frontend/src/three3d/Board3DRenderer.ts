/**
 * The 3D board view: one WebGL context per open 3D panel, its own canvas —
 * never shared with the Pixi renderer. Draws a `Board3DModel`: the board as a
 * slab with its outline and holes, mask / copper / pads / silkscreen baked into
 * one texture per face, and every part as a generated model, merged per
 * material (a few dozen draw calls for thousands of parts). Renders on demand.
 *
 * Teardown releases the context explicitly (`forceContextLoss`): browsers cap
 * live WebGL contexts and every board tab already holds one.
 */
import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { LineSegments2 } from 'three/addons/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/addons/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/addons/lines/LineMaterial.js';
import type { Board3DModel, Board3DPad, Board3DPart } from './board3d-model';
import { buildPartModel, MAT } from './part-models';
import { buildLabelMesh, type LabelSpec } from './part-labels';
import { SEL_COLOURS, DEFAULT_VIEW3D_SETTINGS, QUALITY_PRESETS, type View3DSettings } from '../store/view3d-store';
import type { GhostMode, NetLineMode } from '../store/board-store';
import { renderSettingsStore, isGroundNet } from '../store/render-settings';

export type View3DPreset = 'iso' | 'top' | 'bottom' | 'edge';
const T = 1.6, TOP = T / 2;

/** Build stage ids; the view shows them in the interface language. */
export type Board3DStage = 'boardFaces' | 'copperLayers' | 'parts' | 'picking' | 'labels' | 'ready';

export class Board3DRenderer {
  readonly canvas: HTMLCanvasElement;
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(35, 1, 0.5, 5000);
  /** The point the camera looks at. Turning pivots about the selected part, else the board centre. */
  private target = new THREE.Vector3();
  private leftDrag: 'orbit' | 'pan' = 'orbit';
  private selectedPart: number | null = null;
  private boardRoot = new THREE.Group();
  private partsRoot = new THREE.Group();
  private pickRoot = new THREE.Group();
  private hlRoot = new THREE.Group();
  private labelRoot = new THREE.Group();
  /** The layer stack of a multi-layer board: dielectric slices, copper per layer, pours, vias. */
  private stackRoot = new THREE.Group();
  private stack: { layers: { group: THREE.Group; y: number; copper: THREE.Mesh | null; litPasses: THREE.Mesh[]; pour: THREE.Mesh | null }[]; slices: { mesh: THREE.Mesh; y: number; edges: THREE.LineSegments }[]; vias: THREE.InstancedMesh | null; litVias: THREE.InstancedMesh | null; faces: THREE.Mesh[]; slab: THREE.Mesh | null } | null = null;
  private layerStates: { visible: boolean; color: number }[] = [];
  private layerEmphasis: number | null = null;
  private labelMat: THREE.ShaderMaterial | null = null;
  private labelMats: THREE.ShaderMaterial[] = [];
  private model: Board3DModel | null = null;
  private pickBoxes: THREE.Mesh[] = [];
  private partByIndex = new Map<number, { part: Board3DPart; box: THREE.Box3 }>();
  private dirty = true;
  private raf = 0;
  private anim: { from: THREE.Vector3; to: THREE.Vector3; tf: THREE.Vector3; tt: THREE.Vector3; t0: number; uf: THREE.Vector3; ut: THREE.Vector3 } | null = null;
  private ro: ResizeObserver;
  private ray = new THREE.Raycaster();
  private disposed = false;
  // Two render targets, allocated once per size, both blitted to the canvas with one quad: while the
  // camera moves, a 1× target with no multisampling (a moving frame costs what 1× costs); when it
  // settles, a full-resolution 4× multisampled target, drawn once. The first cut switched the canvas's
  // own pixel ratio instead, and the buffer reallocation cost 40–70 ms at the start and end of every
  // drag — the stutter felt as "degraded after the resolution fix".
  private fullPr = 1;
  private movingUntil = 0;
  private lowRT: THREE.WebGLRenderTarget | null = null;
  private fullRT: THREE.WebGLRenderTarget | null = null;
  private blitScene = new THREE.Scene();
  private blitCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private blitMat = new THREE.MeshBasicMaterial({ depthTest: false, depthWrite: false });
  private lowCfg = { samples: 4, half: false, scale: 1 };
  /** Quality preset: no moving target at all, every frame through the settled one. */
  private movingFull = true;
  /** Measurement hook: the moving target's samples, format and scale (fraction of 1×); reallocates it. */
  private fullCfg = { samples: 4, half: false };
  setFullTarget(cfg: Partial<{ samples: number; half: boolean }>): void { this.fullCfg = { ...this.fullCfg, ...cfg }; this.fullRT?.dispose(); this.fullRT = null; this.resize(); this.warmLowPass(); }
  setLowTarget(cfg: Partial<{ samples: number; half: boolean; scale: number }>): void { this.lowCfg = { ...this.lowCfg, ...cfg }; this.lowRT?.dispose(); this.lowRT = null; this.resize(); this.warmLowPass(); }
  /** A measurement's pixel ratio: the loop leaves it alone until the measurement ends. */
  private benchPr: number | null = null;

  private settings: View3DSettings = DEFAULT_VIEW3D_SETTINGS;
  private netLineMode: NetLineMode = 'off';
  private ghostMode: GhostMode = 'off';
  /** The ribbon's dim button (shared with 2D): the lights go down while a net is lit unless it is off. */
  private dimMode: 'off' | 'dim' | 'darklight' = 'dim';
  setDimMode(mode: 'off' | 'dim' | 'darklight'): void { if (mode === this.dimMode) return; this.dimMode = mode; this.setSelection(this.sel.part, this.sel.net, this.sel.pin); }
  private sel: { part: number | null; net: string | null; pin: number | null } = { part: null, net: null, pin: null };
  private host: HTMLElement;
  constructor(host: HTMLElement) {
    this.host = host;
    this.canvas = document.createElement('canvas');
    this.canvas.className = 'board-3d-canvas';
    host.appendChild(this.canvas);
    // No multisampling on the canvas: a multisampled canvas resolves the whole window every frame,
    // even for a one-quad blit — 8 ms at 2× on an M1, the fixed cost that made moving frames no
    // cheaper than settled ones. Antialiasing happens in the settled frame's own target instead.
    this.renderer = new THREE.WebGLRenderer({ canvas: this.canvas, antialias: false });
    this.fullPr = Math.min(devicePixelRatio, 2);
    this.renderer.setPixelRatio(this.fullPr);
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap; // soft: the map is drawn once, only the board face samples it
    // the key light is fixed to the board and only the camera moves: draw the shadow map once per board
    this.renderer.shadowMap.autoUpdate = false;
    this.scene.background = new THREE.Color(0x16181c);
    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    pmrem.dispose();
    this.scene.environmentIntensity = 0.4;
    const key = new THREE.DirectionalLight(0xffffff, 1.3); key.position.set(-0.4, 1, 0.5); key.castShadow = true; key.shadow.mapSize.set(4096, 4096); key.shadow.bias = -0.0002; key.shadow.normalBias = 0.03; key.shadow.radius = 3;
    const under = new THREE.DirectionalLight(0xffffff, 0.9); under.position.set(-0.3, -1, 0.4);
    this.scene.add(key, key.target, under, new THREE.HemisphereLight(0xffffff, 0x444448, 0.45));
    this.key = key; this.under = under; this.hemi = this.scene.children.find(o => o instanceof THREE.HemisphereLight) as THREE.HemisphereLight;
    this.scene.add(this.boardRoot, this.stackRoot, this.partsRoot, this.pickRoot, this.hlRoot, this.labelRoot);
    // Our own drag handling, not OrbitControls / TrackballControls: turning is free in every
    // direction (an orbit control clamps at the poles and the board got stuck there), and it
    // pivots about a point we choose — the selected part, else the board centre.
    this.canvas.addEventListener('pointerdown', this.onPointerDown);
    this.canvas.addEventListener('pointermove', this.onPointerMove);
    this.canvas.addEventListener('pointerup', this.onPointerUp);
    this.canvas.addEventListener('pointercancel', this.onPointerCancel);
    this.canvas.addEventListener('lostpointercapture', this.onPointerCancel);
    this.canvas.addEventListener('contextmenu', this.onContextMenu);
    // iPadOS delivers a two-finger pinch as WebKit gesture events too, and may never deliver the second finger's
    // pointerdown at all when its own recogniser claims the gesture — the 2D view's rule applies here as well:
    // a complete pointer pair owns the pinch, else the gesture stream does, never both (2026-09-21)
    for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) this.canvas.addEventListener(ev, this.onGesture as EventListener, { passive: false });
    // every wheel is ours: a scroll pans, a pinch or ⌘/Ctrl+scroll zooms at the pointer
    this.canvas.addEventListener('wheel', this.onWheel, { capture: true, passive: false });
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blitMat); quad.frustumCulled = false; this.blitScene.add(quad);
    this.ro = new ResizeObserver(() => this.resize()); this.ro.observe(host);
    this.resize();
    const loop = () => { if (this.disposed) return; this.raf = requestAnimationFrame(loop); this.tick(); };
    this.raf = requestAnimationFrame(loop);
  }
  private key: THREE.DirectionalLight;
  private under: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;

  /** Visual settings (global, from view3dStore). Anything that changes the built scene rebuilds the
   *  part it touches; colours and sizes redraw the selection only. */
  applySettings(s: View3DSettings): void {
    const prev = this.settings; this.settings = s;
    this.labelRoot.visible = s.partNames || s.netNames;
    if (prev.quality !== s.quality) {
      const q = QUALITY_PRESETS[s.quality];
      this.fullPr = Math.min(devicePixelRatio, q.settledPr); this.renderer.setPixelRatio(this.fullPr);
      this.lowCfg = { samples: q.movingSamples, half: false, scale: q.movingScale }; this.fullCfg = { samples: q.settledSamples, half: false }; this.movingFull = q.movingFull;
      this.lowRT?.dispose(); this.lowRT = null; this.fullRT?.dispose(); this.fullRT = null;
      this.resize(); if (this.model) this.warmLowPass();
    }
    const shadows = s.shadows && QUALITY_PRESETS[s.quality].shadows;
    if (this.model && (prev.partNames !== s.partNames || prev.netNames !== s.netNames)) this.buildLabels(this.model);
    if (shadows !== this.renderer.shadowMap.enabled) {
      // a shadow-map switch changes every receiving material's shader: ask them to recompile
      this.renderer.shadowMap.enabled = shadows; this.key.castShadow = shadows; this.renderer.shadowMap.needsUpdate = true;
      this.boardRoot.traverse(o => { if (o instanceof THREE.Mesh) for (const m of Array.isArray(o.material) ? o.material : [o.material]) m.needsUpdate = true; });
    }
    if (prev.parts !== s.parts) this.applyPartsMode();
    if (prev.copperLayers !== s.copperLayers || prev.xray !== s.xray || prev.explode !== s.explode || prev.viaScale !== s.viaScale || prev.viaOpacity !== s.viaOpacity || prev.boardLook !== s.boardLook || prev.layerDim !== s.layerDim || prev.pourOpacity !== s.pourOpacity || prev.litViasOnly !== s.litViasOnly || prev.vias !== s.vias) { this.applyStack(); if (this.stack && (prev.explode === 0) !== (s.explode === 0)) this.fit(); } // the stack is eight times taller exploded: refit when it opens or closes
    this.dirty = true; // updateXray runs before the next render and resets any fade when see-through is off
    this.setSelection(this.sel.part, this.sel.net, this.sel.pin);
  }
  /** The ribbon's net-lines mode (shared with 2D): off / star / chain / chain-adjacent. */
  setNetLineMode(mode: NetLineMode): void { if (mode === this.netLineMode) return; this.netLineMode = mode; this.setSelection(this.sel.part, this.sel.net, this.sel.pin); }
  /** The ribbon's hidden-side ghosts (shared with 2D): parts on the lit net on the face the camera does not see. */
  /** Route view (ribbon): with a net lit, only its copper is drawn — the stack runs lit-only and the other vias hide. */
  private traceSolo = false;
  /** Route view's second state: the rest of the copper on every layer, dimmed, around the route. */
  private traceSoloDim = false;
  setTraceSolo(on: boolean, dim = false): void { if (on === this.traceSolo && dim === this.traceSoloDim) return; this.traceSolo = on; this.traceSoloDim = dim; this.applyStack(); this.applyLitNetShader(); }
  /** Route view with a net lit: 'only' draws the route alone, 'dim' the route over the rest, dimmed; null when off. */
  private routeMode(): 'only' | 'dim' | null { return this.traceSolo && this.sel.net ? (this.traceSoloDim ? 'dim' : 'only') : null; }
  setGhostMode(mode: GhostMode): void { if (mode === this.ghostMode) return; this.ghostMode = mode; this.setSelection(this.sel.part, this.sel.net, this.sel.pin); }
  private colour(k: 'netColour' | 'pinColour' | 'partColour'): number { return SEL_COLOURS[this.settings[k]]; }

  // ───────────── board ─────────────
  private buildMs = 0;
  private buildGen = 0;
  private boardShapes: THREE.Shape[] = [];
  private slabMesh: THREE.Mesh | null = null;
  private faceMeshes: THREE.Mesh[] = [];
  setModel(model: Board3DModel): void { void this.setModelStaged(model); }
  /** The scene build in stages — board faces, layer stack, parts, pick grids, labels — with `onStage` awaited between
   *  them, so a progress indicator can paint: on a 7,900-part board the whole build blocks the thread for seconds
   *  (a minute on a slow machine), and before this nothing on screen said so. */
  async setModelStaged(model: Board3DModel, onStage?: (stage: Board3DStage, done: number, total: number) => Promise<void>): Promise<void> {
    const t0 = performance.now(); const gen = ++this.buildGen; this.building = true;
    this.model = model;
    for (const root of [this.boardRoot, this.stackRoot, this.partsRoot, this.pickRoot, this.hlRoot, this.labelRoot]) disposeTree(root);
    this.pickBoxes = []; this.partByIndex.clear(); this.stack = null; this.padMeshes = []; this.sideOffset = 0; this.netIds = new Map(); this.viaKey = ''; this.viasByNet = null; this.liftDirty = true; this.partMats = 'solid'; this.ghostNow = this.ghostTarget = 1;
    const stages: [Board3DStage, () => void][] = [
      ['boardFaces', () => this.buildBoard(model)], ['copperLayers', () => this.buildStack(model)],
      ['parts', () => { this.buildParts(model); if (this.settings.parts !== 'solid') this.applyPartsMode(); }],
      ['picking', () => this.buildPickGrids(model)], ['labels', () => this.buildLabels(model)],
    ];
    for (let i = 0; i < stages.length; i++) {
      if (onStage) { await onStage(stages[i][0], i, stages.length); if (this.disposed || gen !== this.buildGen) return; }
      stages[i][1]();
    }
    if (onStage) await onStage('ready', stages.length, stages.length);
    if (this.disposed || gen !== this.buildGen) return;
    this.building = false;
    const span = Math.max(model.width, model.height);
    Object.assign(this.key.shadow.camera, { left: -span * 0.7, right: span * 0.7, top: span * 0.7, bottom: -span * 0.7, near: 1, far: span * 6 });
    this.key.position.set(-0.4 * span, span * 1.5, 0.5 * span); this.key.shadow.camera.updateProjectionMatrix();
    this.camera.far = span * 20; this.camera.updateProjectionMatrix();
    this.view('iso', false);
    this.renderer.shadowMap.needsUpdate = true;
    this.applySettings(this.settings);
    this.warmLowPass();
    this.buildMs = Math.round(performance.now() - t0);
  }

  private buildBoard(m: Board3DModel): void {
    const shape = new THREE.Shape();
    const outer = m.outlines.slice().sort((a, b) => b.length - a.length)[0];
    outer.forEach(([x, z], i) => (i ? shape.lineTo(x, -z) : shape.moveTo(x, -z)));
    const shapes = [shape];
    for (const o of m.outlines) if (o !== outer) { const s = new THREE.Shape(); o.forEach(([x, z], i) => (i ? s.lineTo(x, -z) : s.moveTo(x, -z))); shapes.push(s); }
    for (const c of m.cutouts) { const h = new THREE.Path(); c.forEach(([x, z], i) => (i ? h.lineTo(x, -z) : h.moveTo(x, -z))); shape.holes.push(h); }
    for (const h of m.holes) { const p = new THREE.Path(); p.absellipse(h.x, -h.z, h.rx, h.rz, 0, Math.PI * 2, true); shape.holes.push(p); }
    const slabGeo = new THREE.ExtrudeGeometry(shapes, { depth: T, bevelEnabled: false, curveSegments: 16 });
    slabGeo.rotateX(-Math.PI / 2); slabGeo.translate(0, -TOP, 0);
    // solder mask is semi-matt: a broad, dull highlight, not a mirror — roughness 0.8 and a quarter of the room light
    const slab = new THREE.Mesh(slabGeo, [new THREE.MeshStandardMaterial({ color: 0x09130d, roughness: 0.8, envMapIntensity: 0.25 }), new THREE.MeshStandardMaterial({ color: 0x6e6448, roughness: 0.95, envMapIntensity: 0.1 })]);
    // the slab must not shadow its own face: that was the speckle (shadow acne) over the whole board
    slab.receiveShadow = true; this.boardRoot.add(slab); this.boardShapes = shapes; this.slabMesh = slab;
    const faceGeo = new THREE.ShapeGeometry(shapes, 16); faceGeo.rotateX(-Math.PI / 2); this.faceMeshes = [];
    for (const side of ['top', 'bottom'] as const) {
      const mat = new THREE.MeshStandardMaterial({ map: this.faceTexture(m, side), roughness: 0.8, envMapIntensity: 0.25, side: side === 'top' ? THREE.FrontSide : THREE.BackSide, polygonOffset: true, polygonOffsetFactor: -1 });
      const face = new THREE.Mesh(faceGeo, mat); face.position.y = side === 'top' ? TOP + 0.002 : -TOP - 0.002; face.receiveShadow = true; this.boardRoot.add(face); this.faceMeshes.push(face);
      const pads = this.padMesh(m, side); pads.userData.side = side; this.boardRoot.add(pads); this.padMeshes.push(pads);
    }
  }

  /** Mask, copper under the mask, exposed pads (gold), mounting rings and silkscreen, baked into one texture. */
  private faceTexture(m: Board3DModel, side: 'top' | 'bottom'): THREE.CanvasTexture {
    const ppm = Math.min(40, 8192 / Math.max(m.width, m.height));
    const cv = document.createElement('canvas'); cv.width = Math.ceil(m.width * ppm); cv.height = Math.ceil(m.height * ppm);
    const c = cv.getContext('2d')!;
    const U = (x: number) => (x + m.width / 2) * ppm, V = (z: number) => (z + m.height / 2) * ppm;
    c.fillStyle = '#0a1710'; c.fillRect(0, 0, cv.width, cv.height); // darker mask: parts, lands and the lit net stand out
    c.strokeStyle = '#13281b'; c.lineCap = 'round';
    for (const t of m.traces) if (t.side === side) { c.lineWidth = Math.max(1, t.w * ppm); c.beginPath(); c.moveTo(U(t.x1), V(t.z1)); c.lineTo(U(t.x2), V(t.z2)); c.stroke(); }
    // lands in the texture too: far away a land is a pixel or two, and a mipmapped texture draws that
    // smoothly where geometry edges crawl; the geometry lands take over once they are a few pixels wide
    c.fillStyle = '#c99a3c';
    for (const p of m.pads) {
      if (p.side !== side && p.side !== 'both') continue;
      c.save(); c.translate(U(p.x), V(p.z));
      if (p.round || p.drill > 0) { c.beginPath(); c.arc(0, 0, Math.max(p.w, p.h) * ppm / 2, 0, Math.PI * 2); c.fill(); }
      else { c.rotate(-p.angle * Math.PI / 180); c.fillRect(-p.w * ppm / 2, -p.h * ppm / 2, p.w * ppm, p.h * ppm); }
      c.restore();
    }
    for (const pt of m.parts) if (pt.est.family === 'hole') { const [x, z] = m.toScene({ x: pt.est.cx, y: pt.est.cy }); c.beginPath(); c.ellipse(U(x), V(z), pt.est.L * ppm / 2, pt.est.W * ppm / 2, 0, 0, Math.PI * 2); c.fill(); }
    c.strokeStyle = '#ecebe4'; c.lineWidth = Math.max(1, 0.14 * ppm); c.lineJoin = 'round';
    for (const s of m.silk) if (s.side === side) { c.beginPath(); s.pts.forEach(([x, z], i) => (i ? c.lineTo(U(x), V(z)) : c.moveTo(U(x), V(z)))); c.stroke(); }
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = Math.min(4, this.renderer.capabilities.getMaxAnisotropy()); // 16× costs at grazing angles over a whole board face
    // ShapeGeometry UVs are the shape's (x, −z) in mm
    tex.repeat.set(1 / m.width, 1 / m.height); tex.offset.set(0.5, 0.5);
    return tex;
  }

  /** The lands as geometry, 8 µm off the face: a texture capped at 8192 px gives a 0.2 mm land eight
   *  pixels and it blurs close up; a quad or a 16-gon stays sharp at any zoom. One mesh per face. */
  private padMesh(m: Board3DModel, side: 'top' | 'bottom'): THREE.Mesh {
    const geos: THREE.BufferGeometry[] = [];
    // holes the file does not tie to a pad's drill (estimated mounting holes): the land centred on one is a ring too
    const holeAt = (x: number, z: number) => { for (const h of m.holes) if (Math.hypot(h.x - x, h.z - z) < 0.05) return Math.min(h.rx, h.rz); return 0; };
    for (const p of m.pads) {
      if (p.side !== side && p.side !== 'both') continue;
      // a drilled land is a ring: its hole is cut through the board and must stay open, not be capped with copper
      const hole = p.drill > 0 ? p.drill / 2 : holeAt(p.x, p.z), outer = Math.max(p.w, p.h) / 2;
      const g0 = hole > 0 && hole < outer ? new THREE.RingGeometry(hole, outer, 24) : p.round || p.drill > 0 ? new THREE.CircleGeometry(outer, 16) : new THREE.PlaneGeometry(p.w, p.h);
      g0.rotateX(side === 'top' ? -Math.PI / 2 : Math.PI / 2); g0.rotateY(p.angle * Math.PI / 180); g0.translate(p.x, side === 'top' ? TOP + 0.008 : -TOP - 0.008, p.z);
      const g = g0.index ? g0.toNonIndexed() : g0; if (g !== g0) g0.dispose();
      g.setAttribute('aSize', new THREE.Float32BufferAttribute(new Float32Array(g.attributes.position.count).fill(Math.min(p.w, p.h)), 1));
      geos.push(g);
    }
    const merged = geos.length ? mergeGeometries(geos) : new THREE.BufferGeometry(); geos.forEach(g => g.dispose());
    const mesh = new THREE.Mesh(merged, this.padMat()); mesh.receiveShadow = true; return mesh;
  }

  /** The land material, patched to drop lands narrower than `uMinPx` on screen (the texture shows them). */
  private padShader: { uniforms: { uViewportH: { value: number }; uXray: { value: number } } } | null = null;
  private padXray = false;
  private padMaterial: THREE.MeshStandardMaterial | null = null;
  private padMat(): THREE.MeshStandardMaterial {
    if (this.padMaterial) return this.padMaterial;
    const mat = PAD_MAT.clone();
    mat.onBeforeCompile = sh => {
      sh.uniforms.uViewportH = { value: this.renderer.domElement.height }; sh.uniforms.uXray = { value: this.padXray ? 1 : 0 };
      this.padShader = sh as unknown as { uniforms: { uViewportH: { value: number }; uXray: { value: number } } };
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aSize; uniform float uViewportH; varying float vPadSize;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvPadSize = aSize;\n{ float pxs = aSize * projectionMatrix[1][1] * 0.5 * uViewportH / max(-mvPosition.z, 1e-3); if (pxs < 3.0) gl_Position = vec4(2.0, 2.0, 2.0, 1.0); }');
      // see-through board: a land fades with its size, so a dense BGA field or a big plate no longer hides the copper
      // under it (45 % below 0.8 mm across, 15 % from 3 mm)
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nuniform float uXray; varying float vPadSize;')
        .replace('#include <color_fragment>', '#include <color_fragment>\nif (uXray > 0.5) diffuseColor.a *= mix(0.45, 0.15, smoothstep(0.8, 3.0, vPadSize));');
    };
    mat.customProgramCacheKey = () => 'padlod';
    this.padMaterial = mat; return mat;
  }

  // ───────────── layer stack ─────────────
  /** Layer i's resting height: the outer layers on the faces, the inner ones evenly spaced through the slab. */
  private layerY(i: number, n: number): number { return n <= 1 ? TOP + 0.01 : TOP - i * T / (n - 1) + (i === 0 ? 0.012 : i === n - 1 ? -0.012 : 0); }
  /** A multi-layer board's stack: one group per copper layer (traces as capsule-shaded instanced quads, pours as
   *  polygons), vias as barrels between their layers, and the slab cut into dielectric slices between the layers so
   *  the stack can be pulled apart (`explode`) and seen through (`xray`). A board with one layer keeps its slab. */
  private buildStack(m: Board3DModel): void {
    const n = m.layerNames.length; if (n < 2 || !(m.copper.length || m.pours.length)) return;
    const stack: NonNullable<typeof this.stack> = { layers: [], slices: [], vias: null, litVias: null, faces: this.faceMeshes, slab: this.slabMesh };
    const quad = new THREE.PlaneGeometry(1, 1); // (u, v) corners in x/y; the shader builds the capsule quad from them
    for (let i = 0; i < n; i++) {
      const group = new THREE.Group(); const y = this.layerY(i, n); group.position.y = y; this.stackRoot.add(group);
      const segs = m.copper.filter(c => c.layer === i); let copper: THREE.Mesh | null = null; const litPasses: THREE.Mesh[] = [];
      if (segs.length) {
        const g = new THREE.InstancedBufferGeometry(); g.index = quad.index; g.setAttribute('position', quad.attributes.position); g.setAttribute('uv', quad.attributes.uv); g.instanceCount = segs.length;
        const a = new Float32Array(segs.length * 2), b = new Float32Array(segs.length * 2), w = new Float32Array(segs.length), nid = new Float32Array(segs.length);
        segs.forEach((c, k) => { a[k * 2] = c.x1; a[k * 2 + 1] = c.z1; b[k * 2] = c.x2; b[k * 2 + 1] = c.z2; w[k] = c.w; nid[k] = this.netId(c.net); });
        g.setAttribute('aP1', new THREE.InstancedBufferAttribute(a, 2)); g.setAttribute('aP2', new THREE.InstancedBufferAttribute(b, 2)); g.setAttribute('aW', new THREE.InstancedBufferAttribute(w, 1)); g.setAttribute('aNet', new THREE.InstancedBufferAttribute(nid, 1));
        const B = new THREE.Box3(); for (const c of segs) { B.expandByPoint(new THREE.Vector3(c.x1, 0, c.z1)); B.expandByPoint(new THREE.Vector3(c.x2, 0, c.z2)); } B.min.y = -0.1; B.max.y = 0.1; g.boundingBox = B; g.boundingSphere = B.getBoundingSphere(new THREE.Sphere());
        copper = new THREE.Mesh(g, Board3DRenderer.copperMaterial(0, i)); copper.frustumCulled = false; copper.renderOrder = 2; group.add(copper);
        // the lit net in two more passes over the same instances: its dark outline, then its bright core
        for (const pass of [1, 2] as const) { const mesh = new THREE.Mesh(g, Board3DRenderer.copperMaterial(pass, i)); mesh.frustumCulled = false; mesh.renderOrder = 2 + pass * 0.1; group.add(mesh); litPasses.push(mesh); }
      }
      let pour: THREE.Mesh | null = null; const ps = m.pours.filter(q => q.layer === i);
      if (ps.length) {
        const geos: THREE.BufferGeometry[] = [];
        for (const q of ps) { const sh = new THREE.Shape(); q.outer.forEach(([x, z], k) => (k ? sh.lineTo(x, -z) : sh.moveTo(x, -z))); for (const h of q.holes) { const ph = new THREE.Path(); h.forEach(([x, z], k) => (k ? ph.lineTo(x, -z) : ph.moveTo(x, -z))); sh.holes.push(ph); } try { const sg = new THREE.ShapeGeometry(sh, 4); sg.rotateX(-Math.PI / 2); geos.push(sg.index ? sg.toNonIndexed() : sg); } catch { /* a degenerate pour */ } }
        const merged = geos.length ? mergeGeometries(geos) : null; geos.forEach(g => g.dispose());
        if (merged) { pour = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, depthWrite: false, side: THREE.DoubleSide, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 })); pour.renderOrder = 1; group.add(pour); }
      }
      stack.layers.push({ group, y, copper, litPasses, pour });
    }
    // dielectric: one slice between each pair of layers; together they are the slab, which is hidden
    if (this.slabMesh) this.slabMesh.visible = false;
    for (let i = 0; i < n - 1; i++) {
      const y0 = this.layerY(i, n), y1 = this.layerY(i + 1, n), th = y0 - y1 - 0.024;
      const geo = new THREE.ExtrudeGeometry(this.boardShapes, { depth: th, bevelEnabled: false, curveSegments: 16 }); geo.rotateX(-Math.PI / 2); geo.translate(0, -th / 2, 0);
      const mesh = new THREE.Mesh(geo, [new THREE.MeshStandardMaterial({ color: 0x6e6448, roughness: 0.95, envMapIntensity: 0.1 }), new THREE.MeshStandardMaterial({ color: 0x6e6448, roughness: 0.95, envMapIntensity: 0.1 })]);
      mesh.receiveShadow = true; const y = (y0 + y1) / 2; mesh.position.y = y; this.stackRoot.add(mesh);
      const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo, 30), new THREE.LineBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.5, depthWrite: false })); edges.visible = false; mesh.add(edges);
      stack.slices.push({ mesh, y, edges });
    }
    if (m.vias.length) {
      // the via pass: six-sided barrels (the minimal shape that still reads as a tube), one instanced mesh for the
      // unlit vias at a low opacity and one for the lit net's, which flashes; both sized in applyStack
      const barrel = new THREE.CylinderGeometry(1, 1, 1, 6, 1, false);
      const inst = new THREE.InstancedMesh(barrel, new THREE.MeshBasicMaterial({ color: 0xc9a24a, transparent: true, opacity: this.settings.viaOpacity, depthWrite: false }), m.vias.length); inst.renderOrder = 3;
      const lit = new THREE.InstancedMesh(barrel, new THREE.MeshBasicMaterial({ color: 0x19e6ff, transparent: true, opacity: 1, depthWrite: false }), m.vias.length); lit.renderOrder = 4; lit.count = 0;
      inst.frustumCulled = false; lit.frustumCulled = false; this.stackRoot.add(inst, lit); stack.vias = inst; stack.litVias = lit;
    }
    this.stack = stack; this.applyStack();
  }
  /** Net name → small integer for the copper shader (0 = no net). Per model. */
  private netIds = new Map<string, number>();
  private netId(net: string): number { if (!net) return 0; let id = this.netIds.get(net); if (id === undefined) { id = this.netIds.size + 1; this.netIds.set(net, id); } return id; }
  /** A via barrel's radius: the file's via size (most formats give the drill, TVW and GenCAD only the land) capped
   *  at the board's thinnest trace width times the via-size setting — a via is never wider than twice the thinnest
   *  trace at 100 %, so the barrels never dominate the copper they join. */
  private barrelRadius(r: number): number { const cap = (this.model?.minTraceWidth ?? 0.2) * this.settings.viaScale; return Math.min(cap, r * 0.6); }
  /** One material per copper layer: layer colour and alpha, the lit net's id and colour, and `uMode` — 0 draws every
   *  segment (Copper layers on), 1 draws only the lit net's (Copper layers off, a net lit: its traces still show on the
   *  faces, through the dielectric they are inside the board as they should be). A lit segment is drawn in the net
   *  colour at full alpha and a little wider, so it reads over its layer. */
  // The lit net draws in its own layer's colour, saturated and brightened, with a dark edge so it reads on any
  // background; while a net is lit the rest of the copper is darker but stays saturated and opaque enough to follow.
  // Never put a // comment inside the GLSL template: it runs to the end of the line and can swallow code (2026-11-16).
  //
  // A trace is a run of segments, each an instanced capsule. Drawn one by one, every capsule paints its own copy of the
  // overlap at a joint: translucent copper doubled its alpha there, and the lit net's dark edge cut across the next
  // segment's core — the trace read as overlapping patches (2026-11-16). So each pass writes the stencil and tests
  // against it (NotEqual, a ref per layer and pass): every pixel is painted once per pass, the union of the capsules is
  // one solid line. Pass 0 is the unlit copper (the lit net's segments discarded), 1 the lit net's dark outline at its
  // full width, 2 its bright core inside — two unions, so the edge runs round the whole line, never across it.
  private static copperMaterial(pass: 0 | 1 | 2, layer: number): THREE.ShaderMaterial {
    const mat = new THREE.ShaderMaterial({
      uniforms: { uColor: { value: new THREE.Color(0x3fa65b) }, uAlpha: { value: 1 }, uLit: { value: 0 }, uLitColor: { value: new THREE.Color(0x19e6ff) }, uMode: { value: 0 }, uPass: { value: pass }, uViewportH: { value: 1000 } }, transparent: true, depthWrite: false, side: THREE.DoubleSide,
      vertexShader: `attribute vec2 aP1; attribute vec2 aP2; attribute float aW; attribute float aNet; uniform float uLit; uniform float uMode; uniform float uPass; uniform float uViewportH; varying vec2 vLoc; varying float vHalf; varying float vLen;
        void main() { float lit = (uLit > 0.5 && abs(aNet - uLit) < 0.5) ? 1.0 : 0.0;
          bool keep = uPass < 0.5 ? (lit < 0.5 && uMode < 0.5) : (lit > 0.5);
          if (!keep) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
          float w = aW * (lit > 0.5 ? 1.6 : 1.0);
          if (lit > 0.5) { vec4 mc = modelViewMatrix * vec4(0.5 * (aP1.x + aP2.x), 0.0, 0.5 * (aP1.y + aP2.y), 1.0); w = max(w, 3.0 * max(-mc.z, 1e-3) / (projectionMatrix[1][1] * 0.5 * uViewportH)); }
          w *= uPass > 1.5 ? 0.6 : 1.0; vec2 d = aP2 - aP1; float len = length(d); vec2 dir = len > 1e-6 ? d / len : vec2(1.0, 0.0); vec2 perp = vec2(-dir.y, dir.x); float half_ = w * 0.5;
          float u = position.x + 0.5, v = position.y * 2.0; float s = u * (len + w) - half_; vec2 p = aP1 + dir * s + perp * (v * half_);
          vLoc = vec2(s, v * half_); vHalf = half_; vLen = len; gl_Position = projectionMatrix * modelViewMatrix * vec4(p.x, lit > 0.5 ? 0.02 : 0.0, p.y, 1.0); }`,
      fragmentShader: `uniform vec3 uColor; uniform float uAlpha; uniform float uLit; uniform float uPass; varying vec2 vLoc; varying float vHalf; varying float vLen;
        void main() { float s = clamp(vLoc.x, 0.0, vLen); float d = length(vLoc - vec2(s, 0.0)); if (d > vHalf) discard;
          float lum = dot(uColor, vec3(0.299, 0.587, 0.114)); vec3 sat = clamp(mix(vec3(lum), uColor, 1.5), 0.0, 1.0);
          if (uPass > 1.5) gl_FragColor = vec4(clamp(sat * 1.3 + 0.06, 0.0, 1.0), 1.0);
          else if (uPass > 0.5) gl_FragColor = vec4(0.02, 0.02, 0.03, 1.0);
          else if (uLit > 0.5) gl_FragColor = vec4(sat * 0.42, uAlpha * 0.85);
          else gl_FragColor = vec4(uColor, uAlpha); }`,
    });
    mat.stencilWrite = true; mat.stencilRef = 1 + layer * 3 + pass; mat.stencilFunc = THREE.NotEqualStencilFunc;
    mat.stencilZPass = THREE.ReplaceStencilOp; mat.stencilFail = THREE.KeepStencilOp; mat.stencilZFail = THREE.KeepStencilOp;
    return mat;
  }
  /** Every copper material of a layer: the unlit pass and the lit net's two. */
  private static copperMats(L: { copper: THREE.Mesh | null; litPasses: THREE.Mesh[] }): THREE.ShaderMaterial[] {
    return L.copper ? [L.copper, ...L.litPasses].map(x => x.material as THREE.ShaderMaterial) : [];
  }
  /** The lit net onto the copper stack: every layer's shader gets its id; with Copper layers off the stack is shown in
   *  lit-only mode while a net is lit, so the net's traces appear on the faces even on a plain board. */
  private applyLitNet(): void {
    const st = this.stack; if (!st) return;
    // Route only turns the board see-through while a net is lit: that changes the slices and faces, a full pass
    const xrayNow = this.settings.xray || this.settings.copperLayers || (this.traceSolo && !!this.sel.net);
    if (xrayNow !== this.lastXray && !this.inApplyStack) { this.lastXray = xrayNow; this.applyStack(); return; }
    this.applyLitVias(); this.applyLitNetShader();
  }
  private applyLitNetShader(): void {
    const st = this.stack; if (!st) return;
    this.applyDim(); const net = this.sel.net, id = net ? (this.netIds.get(net) ?? 0) : 0, litOnly = this.routeMode() === 'only' || (!this.settings.copperLayers && this.routeMode() !== 'dim');
    st.layers.forEach((L, i) => {
      if (!L.copper) return;
      for (const mat of Board3DRenderer.copperMats(L)) { const u = mat.uniforms; u.uLit.value = id; (u.uLitColor.value as THREE.Color).set(this.colour('netColour')); u.uMode.value = litOnly ? 1 : 0; }
      // lit-only: the net on every layer it uses, whatever the Layers tab hides ("routing follows the side" hides the
      // inner layers by default, and a route that dives through them read as disconnected pieces, 2026-12-12)
      if (litOnly) { L.group.visible = id > 0; if (L.pour) L.pour.visible = false; }
      else if (this.routeMode() === 'dim') {
        // every layer on, the lit net at full strength and the rest faint — fainter still on layers the Layers tab hides
        L.group.visible = true; const shown = this.layerStates[i]?.visible ?? true;
        for (const mat of Board3DRenderer.copperMats(L)) mat.uniforms.uAlpha.value = shown ? 0.3 : 0.12;
        if (L.pour) { L.pour.visible = true; (L.pour.material as THREE.MeshBasicMaterial).opacity = shown ? 0.06 : 0.03; }
      }
      else if (L.pour) { L.pour.visible = true; (L.pour.material as THREE.MeshBasicMaterial).opacity = (id > 0 ? 0.08 : this.settings.pourOpacity) * Math.min(1, 4 / st.layers.length) * (this.layerEmphasis === null || this.layerEmphasis === i ? 1 : this.settings.layerDim); }
    });
    this.dirty = true;
  }
  /** The Layers tab's state for this board: visibility and colour per layer, and the emphasised layer (the rest dim). */
  setLayerStates(states: { visible: boolean; color: number }[], emphasis: number | null): void {
    this.layerStates = states; this.layerEmphasis = emphasis; this.applyStack();
  }
  /** Colours, visibility, X-ray and explode onto the stack — cheap, so every change re-runs it. */
  private inApplyStack = false;
  private applyStack(): void {
    const st = this.stack, s = this.settings; if (!st) return; this.inApplyStack = true;
    const n = st.layers.length, scale = 1 + s.explode * 7;
    st.layers.forEach((L, i) => {
      const state = this.layerStates[i], vis = (state?.visible ?? true) || this.layerEmphasis === i;
      const color = state?.color ?? 0x3fa65b, alpha = this.layerEmphasis === null || this.layerEmphasis === i ? 1 : s.layerDim;
      L.group.visible = s.copperLayers && vis; L.group.position.y = L.y * scale; if (L.pour) L.pour.visible = true;
      for (const mat of Board3DRenderer.copperMats(L)) { (mat.uniforms.uColor.value as THREE.Color).set(color); mat.uniforms.uAlpha.value = alpha; }
      // pours stack up: twelve layers at 35 % each painted a TVW laptop board solid pink (2026-12-14), so a deep stack
      // shares the same total (four layers' worth) between its layers
      if (L.pour) { const mat = L.pour.material as THREE.MeshBasicMaterial; mat.color.set(color); mat.opacity = s.pourOpacity * alpha * Math.min(1, 4 / n); }
    });
    // showing the copper layers is showing the inside: the board goes see-through with them; so does Route only with a
    // net lit, whose route runs mostly on inner layers that an opaque board hides
    const xray = s.xray || s.copperLayers || (this.traceSolo && !!this.sel.net); this.lastXray = xray;
    // the dielectric while see-through, by the chosen look (2026-11-17: the tan read as dull; the look is a setting)
    const look = s.boardLook, faceOpacity = !xray ? 1 : look === 'tan' ? 0.45 : look === 'edges' ? 0.12 : 0.25;
    st.slices.forEach((sl, i) => {
      sl.mesh.position.y = sl.y * scale;
      const layerColour = this.layerStates[i]?.color ?? 0x3fa65b;
      const [colour, opacity] = !xray ? [0x6e6448, 1] : look === 'tan' ? [0x6e6448, 0.22] : look === 'smoke' ? [0x24272c, 0.32] : look === 'glass' ? [0xa8bccf, 0.07] : look === 'layer' ? [layerColour, 0.1] : [0x000000, 0.0];
      // needsUpdate only when the blend mode changes: set on every call it recompiled each slice's program on every
      // selection (applyLitNet used to come through here)
      for (const mat of sl.mesh.material as THREE.MeshStandardMaterial[]) { mat.color.set(colour); if (mat.transparent !== xray) { mat.transparent = xray; mat.depthWrite = !xray; mat.needsUpdate = true; } mat.opacity = opacity; mat.visible = opacity > 0; }
      // every layer's outline while see-through, so the stack reads as layers (FlexBV's "inner layer outlines"); faint in
      // the smoke and tan looks, which used to show none
      sl.edges.visible = xray;
      (sl.edges.material as THREE.LineBasicMaterial).color.set(look === 'layer' ? layerColour : look === 'glass' ? 0xcfe3f5 : 0x9aa4b0); (sl.edges.material as THREE.LineBasicMaterial).opacity = look === 'edges' ? 0.6 : look === 'glass' || look === 'layer' ? 0.3 : 0.15;
    });
    this.padXray = xray; if (this.padShader) this.padShader.uniforms.uXray.value = xray ? 1 : 0;
    if (this.padMaterial && this.padMaterial.transparent !== xray) { this.padMaterial.transparent = xray; this.padMaterial.depthWrite = !xray; this.padMaterial.needsUpdate = true; }
    for (const f of st.faces) { const mat = f.material as THREE.MeshStandardMaterial; if (mat.transparent !== xray) { mat.transparent = xray; mat.depthWrite = !xray; mat.needsUpdate = true; } mat.opacity = faceOpacity; f.position.y = (f.position.y < 0 ? -TOP - 0.002 : TOP + 0.002) * scale; }
    // every via's barrel: only when the geometry behind it changed (explode, via size, the model), not on a selection
    const viaKey = `${scale}|${s.viaScale}|${n}`;
    if (st.vias && this.viaKey !== viaKey) {
      this.viaKey = viaKey;
      const mtx = new THREE.Matrix4(), v = this.model!.vias;
      v.forEach((q, k) => {
        const y0 = this.layerY(q.l0, n) * scale, y1 = this.layerY(q.l1, n) * scale, r = this.barrelRadius(q.r);
        mtx.makeScale(r, Math.max(0.05, y0 - y1 + 0.03), r); mtx.setPosition(q.x, (y0 + y1) / 2, q.z); st.vias!.setMatrixAt(k, mtx);
      });
      st.vias.instanceMatrix.needsUpdate = true;
    }
    const sideOffset = TOP * (scale - 1);
    if (sideOffset !== this.sideOffset || this.liftDirty) {
      this.sideOffset = sideOffset; this.liftDirty = false;
      for (const g of [this.partsRoot, this.pickRoot, this.hlRoot, this.labelRoot]) g.traverse(o => { if (o.userData.side) o.position.y = (o.userData.side === 'top' ? 1 : -1) * this.sideOffset; });
      for (const pm of this.padMeshes) pm.position.y = (pm.userData.side === 'top' ? 1 : -1) * this.sideOffset;
      this.renderer.shadowMap.needsUpdate = true;
    }
    this.dirty = true;
    this.inApplyStack = false; this.applyLitVias(); this.applyLitNetShader();
  }
  private viaKey = '';
  private litIdShown = 0; private litSince = 0;
  private lastXray = false;
  /** Set when parts or labels are rebuilt, so the next applyStack lifts them to the exploded faces again. */
  private liftDirty = true;
  /** Via indices by net id, for the lit net's via pass. */
  private viasByNet: Map<number, number[]> | null = null;
  /** The lit net's via pass and the other vias' visibility and strength — what a selection changes, nothing else. */
  private applyLitVias(): void {
    const st = this.stack, s = this.settings, m = this.model; if (!st?.vias || !m) return;
    const n = st.layers.length, scale = 1 + s.explode * 7, litId = this.sel.net ? (this.netIds.get(this.sel.net) ?? 0) : 0;
    if (!this.viasByNet) { this.viasByNet = new Map(); m.vias.forEach((q, k) => { const id = this.netId(q.net); if (!id) return; const a = this.viasByNet!.get(id); if (a) a.push(k); else this.viasByNet!.set(id, [k]); }); }
    if (litId !== this.litIdShown) { this.litIdShown = litId; this.litSince = performance.now(); }
    let k2 = 0;
    if (litId && st.litVias) {
      const mtx = new THREE.Matrix4();
      for (const k of this.viasByNet.get(litId) ?? []) {
        const q = m.vias[k], y0 = this.layerY(q.l0, n) * scale, y1 = this.layerY(q.l1, n) * scale, lr = Math.max(this.barrelRadius(q.r) * 1.3, this.litViaMin);
        // makeScale resets the translation: set the position after it, or every lit via lands on the board's centre
        mtx.makeScale(lr, Math.max(0.05, y0 - y1 + 0.06), lr); mtx.setPosition(q.x, (y0 + y1) / 2, q.z); st.litVias.setMatrixAt(k2++, mtx);
      }
    }
    // The vias of unlit nets follow the Vias setting (on by default), not the copper layers: on a plain board they
    // show as the drill dots they are. The lit net's vias (litVias, below) always show.
    st.vias.visible = (s.vias || this.routeMode() === 'dim') && this.routeMode() !== 'only' && !(s.litViasOnly && litId); (st.vias.material as THREE.MeshBasicMaterial).opacity = s.viaOpacity * (litId ? 0.3 : 1);
    if (st.litVias) { st.litVias.count = k2; st.litVias.instanceMatrix.needsUpdate = true; st.litVias.visible = k2 > 0; ((st.litVias.material as THREE.MeshBasicMaterial).color).set(this.colour('netColour')); }
    this.dirty = true;
  }
  /** How far the top face (and everything on it) sits above its resting height while exploded; the bottom sits as far below. */
  private sideOffset = 0;
  private padMeshes: THREE.Mesh[] = [];

  /** Large bodies that stand over their own pins (BGAs, QFNs, connectors…) are kept as their own
   *  meshes with their own materials, so they can turn see-through when zoomed into or selected. */
  private static seeThrough(e: Board3DPart['est']): boolean {
    const area = e.L * e.W;
    return area >= 12 || (area >= 4 && ['bga', 'qfn', 'son', 'b2b', 'conn', 'usb-c', 'soic'].includes(e.family));
  }
  /** See-through parts share one mesh per material with everything else that fades; each part owns a
   *  vertex range whose `aOpacity` the shader multiplies in. Fading a part writes a few floats — the
   *  first cut gave every such part its own mesh and materials, which was 872 draw calls on a 6k-part board. */
  private xray: { index: number; ranges: { mesh: THREE.Mesh; start: number; count: number }[]; centre: THREE.Vector3; radius: number; opacity: number }[] = [];

  private buildParts(m: Board3DModel): void {
    const shared = { top: new THREE.Group(), bottom: new THREE.Group() }; // merged per side so an exploded view can lift each face's parts with it
    const pickMat = new THREE.MeshBasicMaterial();
    // pick boxes live in one group per side, at the origin, so an exploded view lifts them as a group; tagging each box
    // with its side made applyStack set the box's own position.y to the face offset — 0 unexploded — which sank every
    // box to the board's mid-plane (half inside the board, 2026-12-13: angled clicks found the wrong part 32 of 38 times)
    const pickSide = { top: new THREE.Group(), bottom: new THREE.Group() };
    pickSide.top.userData.side = 'top'; pickSide.bottom.userData.side = 'bottom'; this.pickRoot.add(pickSide.top, pickSide.bottom);
    this.xray = [];
    const fading: { index: number; holder: THREE.Group; centre: THREE.Vector3; radius: number; side: 'top' | 'bottom' }[] = [];
    for (const part of m.parts) {
      const e = part.est; if (!e.populated) continue;
      const g = buildPartModel(e); if (!g) continue;
      const bottom = part.side === 'bottom';
      const [x, z] = m.toScene({ x: e.cx, y: e.cy });
      const holder = new THREE.Group(); holder.position.set(x, bottom ? -TOP : TOP, z);
      if (bottom) holder.rotation.x = Math.PI;
      g.rotation.y = (bottom ? -1 : 1) * e.rotDeg * Math.PI / 180;
      holder.add(g);
      holder.updateMatrixWorld(true);
      const bb = new THREE.Box3().setFromObject(holder);
      if (bb.isEmpty()) continue;
      const size = bb.getSize(new THREE.Vector3()).max(new THREE.Vector3(0.2, 0.2, 0.2));
      // the pick box follows the body's own frame: a world-aligned box around a part turned 45° claims its neighbours
      const inv = new THREE.Matrix4().copy(g.matrixWorld).invert(), local = new THREE.Box3(), rel = new THREE.Matrix4();
      g.traverse(o => { const geo = (o as THREE.Mesh).geometry; if (!(o as THREE.Mesh).isMesh || !geo) return; if (!geo.boundingBox) geo.computeBoundingBox(); local.union(geo.boundingBox!.clone().applyMatrix4(rel.multiplyMatrices(inv, o.matrixWorld))); });
      if (local.isEmpty()) local.copy(bb).applyMatrix4(inv);
      const ls = local.getSize(new THREE.Vector3()).max(new THREE.Vector3(0.2, 0.2, 0.2));
      const pb = new THREE.Mesh(new THREE.BoxGeometry(ls.x, ls.y, ls.z), pickMat);
      pb.position.copy(local.getCenter(new THREE.Vector3()));
      const frame = new THREE.Group(); frame.matrixAutoUpdate = false; frame.matrix.copy(g.matrixWorld); frame.add(pb);
      pb.visible = false; pb.userData.index = part.index;
      pickSide[part.side].add(frame); this.pickBoxes.push(pb); this.partByIndex.set(part.index, { part, box: bb });
      if (Board3DRenderer.seeThrough(e)) fading.push({ index: part.index, holder, centre: bb.getCenter(new THREE.Vector3()), radius: size.length() / 2, side: part.side });
      else shared[part.side].add(holder);
    }
    for (const side of ['top', 'bottom'] as const) { const g = new THREE.Group(); g.userData.side = side; this.partsRoot.add(g); Board3DRenderer.mergeByMaterial([shared[side]], g, mat => mat); }
    this.buildFadingParts(fading);
    this.dirty = true;
  }
  /** The see-through parts: merged per material like the rest, but with an `aOpacity` vertex
   *  attribute and a material patched to multiply it in; each part keeps its vertex ranges. */
  private buildFadingParts(parts: { index: number; holder: THREE.Group; centre: THREE.Vector3; radius: number; side: 'top' | 'bottom' }[]): void {
    type Bucket = { mat: THREE.Material; indexed: boolean; geos: THREE.BufferGeometry[]; owners: { index: number; count: number }[]; side: 'top' | 'bottom' };
    const buckets = new Map<string, Bucket>();
    for (const p of parts) {
      p.holder.updateMatrixWorld(true);
      p.holder.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        const g = o.geometry.clone();
        for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
        g.applyMatrix4(o.matrixWorld);
        const mat = o.material as THREE.Material, key = mat.uuid + (g.index ? 'i' : 'f') + p.side;
        let b = buckets.get(key); if (!b) buckets.set(key, (b = { mat, indexed: !!g.index, geos: [], owners: [], side: p.side }));
        b.geos.push(g); b.owners.push({ index: p.index, count: g.attributes.position.count });
      });
    }
    const byIndex = new Map(parts.map(p => [p.index, { index: p.index, ranges: [] as { mesh: THREE.Mesh; start: number; count: number }[], centre: p.centre, radius: p.radius, opacity: 1 }]));
    for (const b of buckets.values()) {
      const merged = mergeGeometries(b.geos); b.geos.forEach(g => g.dispose()); if (!merged) continue;
      const n = merged.attributes.position.count, op = new THREE.Float32BufferAttribute(new Float32Array(n).fill(1), 1); op.setUsage(THREE.DynamicDrawUsage);
      merged.setAttribute('aOpacity', op);
      // alpha-to-coverage, not blending: the fade dithers through the MSAA samples and the bodies stay on the
      // opaque pipeline — blending them cost a third of the frame at 2× (they are the biggest surfaces on the board)
      const mat = (b.mat as THREE.MeshStandardMaterial).clone(); mat.alphaToCoverage = true;
      mat.onBeforeCompile = sh => {
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nattribute float aOpacity; varying float vOpacity;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvOpacity = aOpacity;');
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying float vOpacity;').replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.a *= vOpacity;');
      };
      mat.customProgramCacheKey = () => 'fade';
      const mesh = new THREE.Mesh(merged, mat); mesh.castShadow = true; mesh.userData.side = b.side; this.partsRoot.add(mesh);
      let start = 0; for (const o of b.owners) { byIndex.get(o.index)!.ranges.push({ mesh, start, count: o.count }); start += o.count; }
    }
    this.xray = [...byIndex.values()];
  }
  /** Merge every mesh under `roots` into one mesh per material (indices kept), into `into`. */
  private static mergeByMaterial(roots: THREE.Object3D[], into: THREE.Object3D, matFor: (m: THREE.Material) => THREE.Material): void {
    const groups = new Map<THREE.Material, THREE.BufferGeometry[]>(), flat = new Map<THREE.Material, THREE.BufferGeometry[]>();
    for (const root of roots) {
      root.updateMatrixWorld(true);
      root.traverse(o => {
        if (!(o instanceof THREE.Mesh)) return;
        const g = o.geometry.clone();
        for (const k of Object.keys(g.attributes)) if (k !== 'position' && k !== 'normal') g.deleteAttribute(k);
        g.applyMatrix4(o.matrixWorld);
        // mergeGeometries needs all-indexed or all-non-indexed: one bucket each per material
        const key = o.material as THREE.Material, bucket = g.index ? groups : flat;
        let list = bucket.get(key); if (!list) bucket.set(key, (list = [])); list.push(g);
      });
    }
    for (const [mat, list] of [...groups, ...flat]) {
      const merged = mergeGeometries(list); list.forEach(g => g.dispose()); if (!merged) continue;
      // parts cast onto the board; they do not receive (a shadow lookup per part pixel for little to see)
      const mesh = new THREE.Mesh(merged, matFor(mat)); mesh.castShadow = true; into.add(mesh);
    }
  }

  /** See-through for large bodies: they fade as they fill the view (zooming into a BGA shows its
   *  lands and the lit net under it), and the selected part fades when one of its pins is picked. */
  private updateXray(): void {
    const focal = 1 / Math.tan(this.camera.fov * Math.PI / 360), touched = new Set<THREE.Mesh>();
    for (const x of this.xray) {
      const dist = Math.max(0.1, this.camera.position.distanceTo(x.centre)), frac = x.radius / dist * focal; // share of the half-height
      // fades only when the camera comes closer than ~2× the part's own size (a big SoC must stay solid at a normal look)
      let op = this.settings.seeThrough ? 1 - 0.78 * THREE.MathUtils.smoothstep(frac, 1.6, 3.0) : 1;
      if (x.index === this.selectedPart && this.selectedPin !== null) op = Math.min(op, 0.35);
      if (Math.abs(op - x.opacity) < 0.01) continue;
      x.opacity = op;
      for (const r of x.ranges) { const a = r.mesh.geometry.attributes.aOpacity as THREE.BufferAttribute; (a.array as Float32Array).fill(op, r.start, r.start + r.count); touched.add(r.mesh); }
    }
    for (const mesh of touched) (mesh.geometry.attributes.aOpacity as THREE.BufferAttribute).needsUpdate = true;
  }
  private xrayOpacity(index: number): number { return this.xray.find(x => x.index === index)?.opacity ?? 1; }
  private selectedPin: number | null = null;

  /** Every drawn part's name on its outer face along its long axis, and — close up — every land's
   *  net name on the land, in the net's own tint. One atlas, one mesh, one draw call. */
  private buildLabels(m: Board3DModel): void {
    disposeTree(this.labelRoot); this.labelMat = null; this.labelMats = [];
    const specs: LabelSpec[] = [];
    if (this.settings.partNames) for (const [, { part, box }] of this.partByIndex) {
      const e = part.est, bottom = part.side === 'bottom', c = box.getCenter(new THREE.Vector3());
      const long = Math.max(e.L, e.W), short = Math.min(e.L, e.W);
      // on the body's top, not on whatever sticks up from it (header pins)
      const topY = Math.min(bottom ? -box.min.y : box.max.y, TOP + e.H + 0.05) + 0.012;
      specs.push({ text: part.name, x: c.x, y: bottom ? -topY : topY, z: c.z, height: Math.min(short * 0.45, 1.0), maxLength: long * 0.85, angleDeg: e.L >= e.W ? e.rotDeg : e.rotDeg + 90, side: part.side });
    }
    if (this.settings.netNames) for (const pt of m.parts) {
      const pins = m.pinsOf(pt.index), pads = m.pinPads(pt.index);
      pins.forEach((q, i) => {
        const pad = pads[i]; if (!pad || !q.net) return;
        const long = Math.max(pad.w, pad.h), short = Math.min(pad.w, pad.h);
        if (short < 0.12) return;
        for (const side of pad.side === 'both' ? (['top', 'bottom'] as const) : [q.side]) {
          // along the land's long axis; `angle` is the land's own turn (CCW, board frame)
          specs.push({ text: q.net, x: pad.x, y: side === 'top' ? TOP + 0.02 : -TOP - 0.02, z: pad.z, height: Math.min(short * 0.7, 0.5), maxLength: long * 0.95, angleDeg: pad.w >= pad.h ? pad.angle : pad.angle + 90, side, colour: 0xbfe9ff, showAtPx: 12 });
        }
      });
    }
    for (const side of ['top', 'bottom'] as const) {
      const mesh = buildLabelMesh(specs.filter(sp => sp.side === side)); if (!mesh) continue;
      this.labelMat = mesh.material as THREE.ShaderMaterial; this.labelMat.uniforms.viewportH.value = this.renderer.domElement.height; this.labelMats.push(this.labelMat);
      mesh.userData.side = side; this.labelRoot.add(mesh);
    }
    if (this.sideOffset) { this.liftDirty = true; this.applyStack(); }
  }

  // ───────────── pick grids (pads by pin, traces), 1 mm cells ─────────────
  private padGrid = new Map<string, { part: number; pin: number; pad: Board3DPad }[]>();
  private traceGrid = new Map<string, number[]>();
  /** Every layer's copper by 1 mm cell (indices into `model.copper`), so a click on the stack finds its trace. */
  private copperGrid = new Map<number, Map<string, number[]>>();
  private static cellKey(x: number, z: number) { return `${Math.floor(x)},${Math.floor(z)}`; }
  /** The cell under a point and its eight neighbours: a segment is filed under the cells its centre line crosses, so a
   *  click within the tolerance but over the next cell missed it (thin traces near a cell edge were unclickable). */
  private static cellsAround(x: number, z: number): string[] { const cx = Math.floor(x), cz = Math.floor(z), out: string[] = []; for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) out.push(`${cx + a},${cz + b}`); return out; }
  private static near<T>(grid: Map<string, T[]> | undefined, x: number, z: number): Set<T> { const out = new Set<T>(); if (!grid) return out; for (const k of Board3DRenderer.cellsAround(x, z)) for (const v of grid.get(k) ?? []) out.add(v); return out; }
  /** Vias by 1 mm cell (indices into `model.vias`). */
  private viaGrid = new Map<string, number[]>();
  private buildPickGrids(m: Board3DModel): void {
    this.padGrid.clear(); this.traceGrid.clear(); this.copperGrid.clear(); this.viaGrid.clear();
    m.vias.forEach((v, i) => { const k = Board3DRenderer.cellKey(v.x, v.z); const l = this.viaGrid.get(k); if (l) l.push(i); else this.viaGrid.set(k, [i]); });
    m.copper.forEach((t, i) => {
      let g = this.copperGrid.get(t.layer); if (!g) this.copperGrid.set(t.layer, (g = new Map()));
      const n = Math.max(1, Math.ceil(Math.hypot(t.x2 - t.x1, t.z2 - t.z1))); let last = '';
      for (let k = 0; k <= n; k++) { const key = Board3DRenderer.cellKey(t.x1 + (t.x2 - t.x1) * k / n, t.z1 + (t.z2 - t.z1) * k / n); if (key === last) continue; last = key; let l = g.get(key); if (!l) g.set(key, (l = [])); l.push(i); }
    });
    for (const pt of m.parts) m.pinPads(pt.index).forEach((pad, pin) => {
      if (!pad) return; const r = Math.max(pad.w, pad.h) / 2;
      for (let x = Math.floor(pad.x - r); x <= Math.floor(pad.x + r); x++) for (let z = Math.floor(pad.z - r); z <= Math.floor(pad.z + r); z++) {
        const k = `${x},${z}`; let l = this.padGrid.get(k); if (!l) this.padGrid.set(k, (l = [])); l.push({ part: pt.index, pin, pad });
      }
    });
    m.traces.forEach((t, i) => {
      const n = Math.max(1, Math.ceil(Math.hypot(t.x2 - t.x1, t.z2 - t.z1)));
      let last = '';
      for (let k = 0; k <= n; k++) { const key = Board3DRenderer.cellKey(t.x1 + (t.x2 - t.x1) * k / n, t.z1 + (t.z2 - t.z1) * k / n); if (key === last) continue; last = key; let l = this.traceGrid.get(key); if (!l) this.traceGrid.set(key, (l = [])); l.push(i); }
    });
  }
  private static inPad(pad: Board3DPad, x: number, z: number, margin: number): boolean {
    const dx = x - pad.x, dz = z - pad.z;
    if (pad.round) return Math.hypot(dx, dz) <= Math.max(pad.w, pad.h) / 2 + margin;
    const a = pad.angle * Math.PI / 180, lx = dx * Math.cos(a) - dz * Math.sin(a), lz = dx * Math.sin(a) + dz * Math.cos(a); // scene z = −board y
    return Math.abs(lx) <= pad.w / 2 + margin && Math.abs(lz) <= pad.h / 2 + margin;
  }

  /** What is under a screen point: a part body, a pin (its land, or the part of a
   *  body standing on it — a chip's end cap), or a trace's net on the visible face. */
  /** The nearest drawn via under the ray: its barrel crosses each layer plane it spans, so the ray is tested at those
   *  planes (and at the outer faces); a lit via counts at its drawn, enlarged size. Vias were not clickable at all. */
  private pickVia(tol: number): { d: number; net: string } | null {
    const m = this.model, st = this.stack; if (!m || !st?.vias || !m.vias.length) return null;
    const litId = this.sel.net ? (this.netIds.get(this.sel.net) ?? 0) : 0, allShown = st.vias.visible, litShown = !!st.litVias?.visible;
    if (!allShown && !litShown) return null;
    const n = st.layers.length, scale = 1 + this.settings.explode * 7;
    let best: { d: number; off: number; net: string } | null = null;
    for (let i = 0; i < n; i++) {
      const y = this.layerY(i, n) * scale, pt = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), new THREE.Vector3()); if (!pt) continue;
      for (const k of Board3DRenderer.near(this.viaGrid, pt.x, pt.z)) {
        const q = m.vias[k]; if (i < q.l0 || i > q.l1 || !q.net) continue;
        const lit = litId !== 0 && this.netId(q.net) === litId; if (!(allShown || (lit && litShown))) continue;
        const r = lit ? Math.max(this.barrelRadius(q.r) * 1.3, this.litViaMin) : this.barrelRadius(q.r);
        const off = Math.hypot(pt.x - q.x, pt.z - q.z); if (off > r + tol) continue;
        // nearest the camera first; on one plane, nearest the pointer (vias at fine pitch overlap within the tolerance)
        const d = this.camera.position.distanceTo(pt); if (!best || d < best.d - 1e-3 || (Math.abs(d - best.d) <= 1e-3 && off < best.off)) best = { d, off, net: q.net };
      }
    }
    return best;
  }
  /** The net of the copper under the ray on the stack's visible layers, nearest the camera first. */
  private pickStackNet(r: DOMRect): string | null {
    const m = this.model!;
    // the stack: every visible copper layer is a plane the ray crosses; the first (nearest the camera) with a trace
    // under the point wins. Only what is drawn can be clicked — in lit-only mode that is the lit net alone. The
    // tolerance is three screen pixels, so a hair-thin inner trace is still clickable when zoomed out.
    if (this.stack) {
      const litId = this.sel.net ? (this.netIds.get(this.sel.net) ?? 0) : 0, litOnly = this.routeMode() === 'only' || (!this.settings.copperLayers && this.routeMode() !== 'dim');
      const dist = this.camera.position.distanceTo(this.target), tol = 3 * 2 * dist * Math.tan(this.camera.fov * Math.PI / 360) / Math.max(1, r.height);
      const hits: { d: number; net: string }[] = [];
      for (let i = 0; i < this.stack.layers.length; i++) {
        const L = this.stack.layers[i]; if (!L.group.visible || !L.copper) continue;
        const pt = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -L.group.position.y), new THREE.Vector3()); if (!pt) continue;
        let best: string | null = null, bd = Infinity;
        for (const k of Board3DRenderer.near(this.copperGrid.get(i), pt.x, pt.z)) {
          const t = m.copper[k]; if (!t.net || (litOnly && this.netIds.get(t.net) !== litId)) continue;
          const ex = t.x2 - t.x1, ez = t.z2 - t.z1, L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((pt.x - t.x1) * ex + (pt.z - t.z1) * ez) / L2));
          const d = Math.hypot(pt.x - t.x1 - ex * u, pt.z - t.z1 - ez * u);
          if (d <= t.w / 2 + tol && d < bd) { bd = d; best = t.net; }
        }
        if (best) hits.push({ d: this.camera.position.distanceTo(pt), net: best });
      }
      if (hits.length) return hits.sort((a, b) => a.d - b.d)[0].net;
    }
    return null;
  }
  pickAt(clientX: number, clientY: number): { part: number | null; pin: number | null; net: string | null } {
    const m = this.model; if (!m) return { part: null, pin: null, net: null };
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -(clientY - r.top) / r.height * 2 + 1), this.camera);
    const fromAbove = this.camera.position.y >= this.target.y;
    const side: 'top' | 'bottom' = fromAbove ? 'top' : 'bottom';
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), fromAbove ? -TOP : TOP), onFace = new THREE.Vector3();
    const faceHit = this.ray.ray.intersectPlane(plane, onFace);
    const hit = this.settings.parts === 'off' ? undefined : this.ray.intersectObjects(this.pickBoxes, false)[0]; // hidden bodies are not clickable
    const pxTol = 3 * 2 * this.camera.position.distanceTo(this.target) * Math.tan(this.camera.fov * Math.PI / 360) / Math.max(1, r.height);
    const via = this.pickVia(pxTol);
    // bodies the user set to ghost or hidden are not what the eye is on: copper drawn under one wins over the body (a
    // pin of it still does, below). The automatic ghosting around a lit net does not count — the next click is usually
    // on another part. A via in front of a body wins either way.
    const bodiesBack = this.settings.parts !== 'solid';
    if (via && (!hit || via.d < hit.distance)) return { part: null, pin: null, net: via.net };
    if (hit) {
      const index = hit.object.userData.index as number, pads = m.pinPads(index);
      const pinAt = (pt: THREE.Vector3) => (pads.filter(Boolean).length > 1 ? pads.findIndex(p => p && Board3DRenderer.inPad(p, pt.x, pt.z, 0.05)) : -1);
      // Drill down: a click on the part already selected, or on a body gone see-through, picks the
      // pin under the pointer (its land on the face below) — a BGA ball, a QFN pad.
      if (faceHit && (index === this.selectedPart || this.xrayOpacity(index) < 0.6)) { const pin = pinAt(onFace); if (pin >= 0) return { part: index, pin, net: null }; }
      // Otherwise only a terminal you can see picks a pin: the body's surface near the board, over a land (end caps, feet).
      // a two- or three-terminal part's terminals are its end caps, full height: any hit over a land is that terminal
      const nearBoard = Math.abs(hit.point.y) < TOP + 0.4 || m.pinsOf(index).length <= 3;
      if (nearBoard) { const pin = pinAt(hit.point); if (pin >= 0) return { part: index, pin, net: null }; }
      // seen at an angle the cap a passive is clicked on sits above and beside its land: where the ray reaches the board
      // under it is the land being pointed at
      if (faceHit && m.pinsOf(index).length <= 3) { const pin = pinAt(onFace); if (pin >= 0) return { part: index, pin, net: null }; }
      if (bodiesBack) { if (via) return { part: null, pin: null, net: via.net }; const net = this.pickStackNet(r); if (net) return { part: null, pin: null, net }; }
      return { part: index, pin: null, net: null };
    }
    { const net = this.pickStackNet(r); if (net) return { part: null, pin: null, net }; }
    if (!faceHit) return { part: null, pin: null, net: null };
    // bare face: a land (test points, exposed pads), else copper under the mask
    for (const c of this.padGrid.get(Board3DRenderer.cellKey(onFace.x, onFace.z)) ?? [])
      if ((c.pad.side === side || c.pad.side === 'both') && Board3DRenderer.inPad(c.pad, onFace.x, onFace.z, 0.08)) return { part: c.part, pin: c.pin, net: null };
    let best: string | null = null, bd = Infinity;
    for (const i of Board3DRenderer.near(this.traceGrid, onFace.x, onFace.z)) {
      const t = m.traces[i]; if (t.side !== side || !t.net) continue;
      const ex = t.x2 - t.x1, ez = t.z2 - t.z1, L2 = ex * ex + ez * ez || 1, u = Math.max(0, Math.min(1, ((onFace.x - t.x1) * ex + (onFace.z - t.z1) * ez) / L2));
      const d = Math.hypot(onFace.x - t.x1 - ex * u, onFace.z - t.z1 - ez * u);
      if (d <= t.w / 2 + 0.08 && d < bd) { bd = d; best = t.net; }
    }
    return { part: null, pin: null, net: best };
  }

  // ───────────── selection ─────────────
  /** Three levels in colours nothing on a board has (green mask, gold lands, tan / black / grey
   *  bodies, white names), so the eye finds the one thing that was picked:
   *   - the picked pin: its land in the pin colour, with a small ring of constant screen size that
   *     shows through any body above it — small, so it covers nothing and competes with no name;
   *   - the net: every land on it in the net colour, every part on it outlined; lands hidden under
   *     a body get a dot that shows through (not on huge nets like GND); net lines per the ribbon's mode;
   *   - the selected part: a thick outline and a faint veil; see-through once a pin of it is picked.
   *  With "dim the rest" on, the lights go down while a net is lit, and these (unlit) stay bright. */
  setSelection(partIndex: number | null, net: string | null, pinIndex: number | null = null): void {
    this.selectedPart = partIndex; this.selectedPin = pinIndex; this.sel = { part: partIndex, net, pin: pinIndex };
    disposeTree(this.hlRoot); this.lineMats = []; this.markers = [];
    const m = this.model; if (!m) return;
    const NET = this.colour('netColour'), PIN = this.colour('pinColour'), PART = this.colour('partColour'), px = this.settings.outlinePx;
    if (net) {
      this.hlRoot.add(this.netPads(m, net, partIndex, pinIndex, NET, PIN));
      for (const [index, { box }] of this.partByIndex) {
        if (index === partIndex || !m.pinsOf(index).some(q => q.net === net)) continue;
        this.hlRoot.add(this.thickBox(box, 0.12, NET, px));
      }
      this.hlRoot.add(this.netMarkers(m, net, partIndex, pinIndex, NET));
      this.hlRoot.add(this.netLines(m, net, partIndex, pinIndex, NET, px));
      this.hlRoot.add(this.ghosts(m, net, px));
    }
    if (partIndex !== null) {
      const e = this.partByIndex.get(partIndex);
      const box = e?.box ?? (() => { const pins = m.pinsOf(partIndex); if (!pins.length) return null; const b = new THREE.Box3(); for (const q of pins) b.expandByPoint(new THREE.Vector3(q.x, q.side === 'top' ? TOP : -TOP, q.z)); return b.expandByScalar(0.3); })();
      if (box) {
        this.hlRoot.add(this.thickBox(box, 0.25, PART, px + 1));
        if (pinIndex === null) { const sz = box.getSize(new THREE.Vector3()).addScalar(0.25), veil = new THREE.Mesh(new THREE.BoxGeometry(sz.x, Math.max(sz.y, 0.3), sz.z), new THREE.MeshBasicMaterial({ color: PART, transparent: true, opacity: 0.14, depthWrite: false })); veil.position.copy(box.getCenter(new THREE.Vector3())); veil.renderOrder = 5; this.hlRoot.add(veil); }
      }
      if (pinIndex !== null) { const pad = m.pinPads(partIndex)[pinIndex], q = m.pinsOf(partIndex)[pinIndex]; if (pad || q) this.hlRoot.add(this.pinRing(pad?.x ?? q.x, pad?.z ?? q.z, (pad?.side ?? q.side) === 'bottom', PIN)); }
    }
    // dim: lights down while a net is lit; the selection is unlit and keeps its colour
    // faded in over ~200 ms by tick (applyDim): switched in one frame, the whole scene jumped dark and back on every
    // pin ↔ part click, which read as the screen blinking (2026-12-14)
    this.dimTarget = net && this.dimMode !== 'off' ? 1 : 0;
    this.applyLitNet(); this.applyPartsMode();
    // an exploded view lifts each face's highlights with the face: a highlight whose geometry lies on one side is tagged
    // with it (net lines between the faces and anything spanning both stay in place)
    this.hlRoot.traverse(o => { if (o === this.hlRoot || o.userData.side !== undefined || o.userData.face) return; if (!(o instanceof THREE.Mesh)) return; const g = o.geometry; if (!g.boundingBox) g.computeBoundingBox(); const bb = g.boundingBox; if (!bb || bb.isEmpty()) return; const y0 = bb.min.y + o.position.y, y1 = bb.max.y + o.position.y; o.userData.side = y0 > 0 ? 'top' : y1 < 0 ? 'bottom' : null; });
    this.hlRoot.traverse(o => { if (o.userData.face && !o.userData.side) o.userData.side = o.userData.face; });
    if (this.sideOffset) this.hlRoot.traverse(o => { if (o.userData.side) o.position.y = (o.userData.side === 'top' ? 1 : -1) * this.sideOffset; });
    this.dirty = true;
  }

  /** The component bodies: solid, ghosted or hidden. Ghosting swaps each body mesh's material for a translucent clone
   *  (cached per material) and back, so no rebuild; the pick boxes stay, a hidden part can still be clicked. */
  private ghostMats = new Map<THREE.Material, THREE.Material>();
  private applyPartsMode(): void {
    const auto = this.settings.parts === 'solid';
    const mode = auto && this.sel.net ? 'ghost' : this.settings.parts; this.partsRoot.visible = mode !== 'off'; // a lit net is the highlight: solid bodies step back
    if (auto) {
      // the setting is solid and a net lights or goes out: fade the bodies rather than swap them in one frame
      if (mode === 'ghost') { if (this.partMats !== 'ghost') { this.ghostNow = 1; this.swapPartMaterials('ghost'); for (const g of this.ghostMats.values()) g.opacity = 1; } this.ghostTarget = 0.16; }
      else if (this.partMats === 'ghost') this.ghostTarget = 1;
      this.dirty = true; return;
    }
    this.ghostNow = this.ghostTarget = mode === 'ghost' ? 0.16 : 1;
    this.swapPartMaterials(mode === 'ghost' ? 'ghost' : 'solid');
    for (const g of this.ghostMats.values()) g.opacity = 0.16;
  }
  private partMats: 'solid' | 'ghost' = 'solid';
  private swapPartMaterials(mode: 'solid' | 'ghost'): void {
    if (mode === this.partMats) return; this.partMats = mode;
    this.partsRoot.traverse(o => {
      if (!(o instanceof THREE.Mesh)) return;
      const solid = (o.userData.solidMat as THREE.Material | undefined) ?? (o.material as THREE.Material); o.userData.solidMat = solid;
      if (mode === 'ghost') {
        let g = this.ghostMats.get(solid);
        if (!g) { const src = solid as THREE.MeshStandardMaterial; g = new THREE.MeshStandardMaterial({ color: src.color ?? new THREE.Color(0x888888), roughness: 0.6, metalness: 0, transparent: true, opacity: 0.16, depthWrite: false }); this.ghostMats.set(solid, g); }
        o.material = g; o.castShadow = false;
      } else { o.material = solid; o.castShadow = true; }
    });
    this.renderer.shadowMap.needsUpdate = true; this.dirty = true;
  }
  partsMode(): 'solid' | 'ghost' | 'off' { return this.settings.parts; }

  /** Each 3D layer's name and whether its copper is shown — for tests. */
  layerVisibility(): { name: string; visible: boolean }[] { const st = this.stack, m = this.model; if (!st || !m) return []; return st.layers.map((L, i) => ({ name: m.layerNames[i], visible: L.group.visible })); }
  /** The stack as built — for tests. */
  stackInfo(): { layers: number; copperMeshes: number; pourMeshes: number; vias: number; slices: number; sideOffset: number; layerY: number[]; partsVisible: boolean; xray: boolean; litNetId: number; litOnly: boolean; copperGroupsVisible: number; minTraceWidth: number; viaRadius: number; viaOpacity: number; litVias: number; litViaOpacity: number } | null {
    const st = this.stack; if (!st) return null;
    return { layers: st.layers.length, copperMeshes: st.layers.filter(L => L.copper).length, pourMeshes: st.layers.filter(L => L.pour).length, vias: st.vias?.count ?? 0, slices: st.slices.length, sideOffset: this.sideOffset, layerY: st.layers.map(L => L.group.position.y), partsVisible: this.partsRoot.visible, xray: (st.slices[0]?.mesh.material as THREE.MeshStandardMaterial[])[0]?.transparent ?? false, litNetId: st.layers.find(L => L.copper) ? ((st.layers.find(L => L.copper)!.copper!.material as THREE.ShaderMaterial).uniforms.uLit.value as number) : 0, litOnly: st.layers.some(L => L.copper && ((L.copper.material as THREE.ShaderMaterial).uniforms.uMode.value as number) > 0), copperGroupsVisible: st.layers.filter(L => L.group.visible).length, minTraceWidth: this.model?.minTraceWidth ?? 0, viaRadius: this.model?.vias.length ? Math.max(...this.model.vias.map(q => this.barrelRadius(q.r))) : 0, viaOpacity: st.vias ? (st.vias.material as THREE.MeshBasicMaterial).opacity : 0, litVias: st.litVias?.count ?? 0, litViaOpacity: st.litVias ? (st.litVias.material as THREE.MeshBasicMaterial).opacity : 0 };
  }

  /** Hidden-side ghosts: the lit net's parts on the face the camera does not see, drawn through the
   *  board as a translucent box and outline, so a net that crosses to the other side says where it goes
   *  without flipping the board. Ghost blue, as in 2D — never the net colour, so a ghost is never taken
   *  for a part on this face. Disco pulses them. Never on ground. */
  private ghostParts: THREE.Object3D[] = [];
  private ghosts(m: Board3DModel, net: string, px: number): THREE.Group {
    const colour = GHOST_BLUE;
    const g = new THREE.Group(); this.ghostParts = [];
    if (this.ghostMode === 'off' || isGround(net)) return g;
    for (const [index, { part, box }] of this.partByIndex) {
      if (!m.pinsOf(index).some(q => q.net === net)) continue;
      const sz = box.getSize(new THREE.Vector3()).addScalar(0.1), c = box.getCenter(new THREE.Vector3());
      const fill = new THREE.Mesh(new THREE.BoxGeometry(sz.x, Math.max(sz.y, 0.3), sz.z), new THREE.MeshBasicMaterial({ color: colour, transparent: true, opacity: 0.22, depthTest: false, depthWrite: false }));
      fill.position.copy(c); fill.renderOrder = 8;
      const lines = this.thickBox(box, 0.1, colour, Math.max(1, px - 1)); (lines.material as LineMaterial).depthTest = false; (lines.material as LineMaterial).transparent = true; (lines.material as LineMaterial).opacity = 0.7;
      const holder = new THREE.Group(); holder.add(fill, lines); holder.userData.face = part.side; g.add(holder); this.ghostParts.push(holder);
    }
    return g;
  }

  /** Net lines for the lit net, in the ribbon's mode: star from the picked pin (or the selected part)
   *  to every other land on the net, or a nearest-neighbour chain through them. Chain-adjacent lights
   *  the adjacent nets too in 2D; here it chains like chain (the adjacent nets are the store's). Lands
   *  are joined centre to centre, lifted off the face, through bodies. Skipped on huge nets (GND). */
  private netLines(m: Board3DModel, net: string, partIndex: number | null, pinIndex: number | null, colour: number, px: number): THREE.Object3D {
    const g = new THREE.Group(); if (this.netLineMode === 'off' || isGround(net)) return g;
    type L = { x: number; y: number; z: number; part: number; pin: number };
    const lands: L[] = [];
    for (const pt of m.parts) { const pads = m.pinPads(pt.index); m.pinsOf(pt.index).forEach((q, i) => { if (q.net !== net) return; const pad = pads[i]; const top = (pad?.side ?? q.side) !== 'bottom'; lands.push({ x: pad?.x ?? q.x, y: top ? TOP + 0.25 : -TOP - 0.25, z: pad?.z ?? q.z, part: pt.index, pin: i }); }); }
    if (lands.length < 2 || lands.length > 400) return g;
    const segs: number[] = [];
    const push = (a: L, b: L) => segs.push(a.x, a.y, a.z, b.x, b.y, b.z);
    const anchor = pinIndex !== null ? lands.find(l => l.part === partIndex && l.pin === pinIndex) : partIndex !== null ? lands.find(l => l.part === partIndex) : undefined;
    if (this.netLineMode === 'star' && anchor) { for (const l of lands) if (l !== anchor) push(anchor, l); }
    else { // nearest-neighbour chain (Prim), one land per part so a BGA's many balls make one stop
      const stops: L[] = []; const seen = new Set<number>(); for (const l of lands) if (!seen.has(l.part) || (l.part === partIndex && l.pin === pinIndex)) { seen.add(l.part); stops.push(l); }
      const inTree = anchor && stops.includes(anchor) ? [anchor] : [stops[0]], rest = new Set(stops.filter(l => l !== inTree[0]));
      while (rest.size) { let bi = inTree[0], bj: L | null = null, bd = Infinity; for (const a of inTree) for (const b of rest) { const d = (a.x - b.x) ** 2 + (a.z - b.z) ** 2; if (d < bd) { bd = d; bi = a; bj = b; } } if (!bj) break; rest.delete(bj); inTree.push(bj); push(bi, bj); }
    }
    if (!segs.length) return g;
    const geo = new LineSegmentsGeometry().setPositions(segs);
    const mat = new LineMaterial({ color: colour, linewidth: Math.max(1.5, px), worldUnits: false, transparent: true, opacity: 0.85, depthTest: false }); mat.resolution.set(this.renderer.domElement.width, this.renderer.domElement.height);
    this.lineMats.push(mat); const l = new LineSegments2(geo, mat); l.renderOrder = 9; g.add(l);
    return g;
  }

  /** The lands of every pin on `net`, lit on their face; the clicked pin's land brighter. */
  private netPads(m: Board3DModel, net: string, partIndex: number | null, pinIndex: number | null, netColour: number, pinColour: number): THREE.Group {
    const g = new THREE.Group(), lit: THREE.BufferGeometry[] = [], hot: THREE.BufferGeometry[] = [];
    // a big net (GND, a rail) lit as filled lands is a solid field over half the board: past 24 lands they are drawn
    // as outlines, so the lands read and what is between them stays visible
    let count = 0; for (const pt of m.parts) for (const q of m.pinsOf(pt.index)) if (q.net === net) count++;
    const ring = count > 24;
    const outline = (pad: { w: number; h: number; round: boolean }) => {
      if (pad.round) { const r = Math.max(pad.w, pad.h) / 2 + 0.03; return new THREE.RingGeometry(r * 0.72, r, 20); }
      const w = pad.w + 0.06, h = pad.h + 0.06, t = Math.max(0.03, Math.min(w, h) * 0.18), sh = new THREE.Shape();
      sh.moveTo(-w / 2, -h / 2); sh.lineTo(w / 2, -h / 2); sh.lineTo(w / 2, h / 2); sh.lineTo(-w / 2, h / 2); sh.closePath();
      const hole = new THREE.Path(); hole.moveTo(-w / 2 + t, -h / 2 + t); hole.lineTo(-w / 2 + t, h / 2 - t); hole.lineTo(w / 2 - t, h / 2 - t); hole.lineTo(w / 2 - t, -h / 2 + t); hole.closePath(); sh.holes.push(hole);
      return new THREE.ShapeGeometry(sh);
    };
    for (const pt of m.parts) {
      const pins = m.pinsOf(pt.index), pads = m.pinPads(pt.index);
      pins.forEach((q, i) => {
        if (q.net !== net) return;
        const pad = pads[i] ?? { x: q.x, z: q.z, w: q.r * 2, h: q.r * 2, angle: 0, round: true, side: q.side, drill: 0 };
        const faces = pad.side === 'both' ? ['top', 'bottom'] : [q.side];
        for (const f of faces) {
          // facing out of its face (+y on top, −y below), then turned like the land: same footprint either side
          const hotPin = pt.index === partIndex && i === pinIndex; // the picked pin stays filled
          const c = ring && !hotPin ? outline(pad) : pad.round ? new THREE.CircleGeometry(Math.max(pad.w, pad.h) / 2 + 0.03, 20) : new THREE.PlaneGeometry(pad.w + 0.06, pad.h + 0.06);
          c.rotateX(f === 'top' ? -Math.PI / 2 : Math.PI / 2); c.rotateY(pad.angle * Math.PI / 180);
          c.translate(pad.x, f === 'top' ? TOP + 0.012 : -TOP - 0.012, pad.z); (pt.index === partIndex && i === pinIndex ? hot : lit).push(c);
        }
      });
    }
    for (const [list, color] of [[lit, netColour], [hot, pinColour]] as const) {
      if (!list.length) continue; const merged = mergeGeometries(list.map(x => x.index ? x.toNonIndexed() : x)); list.forEach(x => x.dispose()); if (!merged) continue;
      const mesh = new THREE.Mesh(merged, new THREE.MeshBasicMaterial({ color, polygonOffset: true, polygonOffsetFactor: -4, polygonOffsetUnits: -4 })); mesh.renderOrder = 4; g.add(mesh);
    }
    return g;
  }

  /** A small ring of constant screen size at the picked pin, drawn through whatever stands on it:
   *  findable from any distance, and small enough to cover nothing and compete with no name. */
  private pinRing(x: number, z: number, bottom: boolean, colour: number): THREE.Points {
    const pg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute([x, bottom ? -TOP - 0.02 : TOP + 0.02, z], 3));
    const pts = new THREE.Points(pg, new THREE.PointsMaterial({ color: colour, size: this.settings.markerPx, sizeAttenuation: false, map: markerTexture('ring'), transparent: true, depthTest: false, alphaTest: 0.1 }));
    pts.renderOrder = 13; pts.userData.face = bottom ? 'bottom' : 'top'; this.markers.push(pts); return pts;
  }

  /** A box outline in screen-pixel-wide lines (WebGL draws 1-px GL lines, too thin to see on a busy board). */
  private lineMats: LineMaterial[] = [];
  private thickBox(box: THREE.Box3, pad: number, color: number, px: number): LineSegments2 {
    const b = box.clone().expandByScalar(pad / 2), [a, c] = [b.min, b.max];
    const P = [[a.x, a.y, a.z], [c.x, a.y, a.z], [c.x, a.y, c.z], [a.x, a.y, c.z], [a.x, c.y, a.z], [c.x, c.y, a.z], [c.x, c.y, c.z], [a.x, c.y, c.z]];
    const E = [[0, 1], [1, 2], [2, 3], [3, 0], [4, 5], [5, 6], [6, 7], [7, 4], [0, 4], [1, 5], [2, 6], [3, 7]];
    const g = new LineSegmentsGeometry().setPositions(E.flatMap(([i, j]) => [...P[i], ...P[j]]));
    const mat = new LineMaterial({ color, linewidth: px, worldUnits: false }); mat.resolution.set(this.renderer.domElement.width, this.renderer.domElement.height);
    this.lineMats.push(mat); const l = new LineSegments2(g, mat); l.renderOrder = 10; return l;
  }

  /** Lands of the lit net that sit under a body: small markers drawn through the body, on the face the
   *  camera is on (the other face's markers would show through the board). Skipped on huge nets. */
  private markers: THREE.Object3D[] = [];
  private netMarkers(m: Board3DModel, net: string, partIndex: number | null, pinIndex: number | null, colour: number): THREE.Group {
    const g = new THREE.Group(), pts: { x: number; z: number; side: 'top' | 'bottom'; r: number }[] = [];
    for (const [index] of this.partByIndex) m.pinsOf(index).forEach((q, i) => { if (q.net === net && !(index === partIndex && i === pinIndex)) { const pad = m.pinPads(index)[i]; pts.push({ x: pad?.x ?? q.x, z: pad?.z ?? q.z, side: q.side, r: Math.max(0.12, Math.min(0.5, (pad ? Math.min(pad.w, pad.h) : q.r * 2) * 0.45)) }); } });
    if (!pts.length || pts.length > 300) return g;
    for (const side of ['top', 'bottom'] as const) {
      const on = pts.filter(p => p.side === side); if (!on.length) continue;
      const pg = new THREE.BufferGeometry().setAttribute('position', new THREE.Float32BufferAttribute(on.flatMap(p => [p.x, side === 'top' ? TOP + 0.03 : -TOP - 0.03, p.z]), 3));
      const mesh = new THREE.Points(pg, new THREE.PointsMaterial({ color: colour, size: Math.max(5, this.settings.markerPx * 0.55), sizeAttenuation: false, map: markerTexture('dot'), transparent: true, depthTest: false, alphaTest: 0.1 }));
      mesh.renderOrder = 11; mesh.userData.face = side; this.markers.push(mesh); g.add(mesh);
    }
    return g;
  }

  /** Centre the camera on a part without changing the viewing angle. */
  focusPart(partIndex: number): void {
    const e = this.partByIndex.get(partIndex); if (!e) return;
    const c = e.box.getCenter(new THREE.Vector3()), d = this.camera.position.clone().sub(this.target);
    const dist = Math.min(d.length(), Math.max(15, e.box.getSize(new THREE.Vector3()).length() * 6));
    this.animateTo(c.clone().add(d.setLength(dist)), c);
  }

  // ───────────── camera ─────────────
  /** What the ray (already set) meets first: a part body's pick box, else the board face towards the camera, inside the
   *  board's extent. It used to ray-cast the board's meshes, which on a laptop board are ~600k triangles with no
   *  acceleration structure: 40–60 ms per wheel step and per drag start on the Legion 7 Pro (2026-12-14); the face is a
   *  plane, so it is solved, not searched. */
  private anchorOnBoard(): THREE.Vector3 | null {
    const hit = this.settings.parts === 'off' ? undefined : this.ray.intersectObjects(this.pickBoxes, false)[0];
    const fromAbove = this.ray.ray.origin.y >= 0, y = (fromAbove ? 1 : -1) * (TOP + this.sideOffset);
    const face = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), -y), new THREE.Vector3());
    const m = this.model, onBoard = face && m && Math.abs(face.x) <= m.width / 2 + 1 && Math.abs(face.z) <= m.height / 2 + 1 ? face : null;
    if (hit && (!onBoard || hit.distance <= this.ray.ray.origin.distanceTo(onBoard))) return hit.point.clone();
    return onBoard;
  }
  /** Zoom towards (factor < 1) or away from the point under a screen position: it stays under the pointer. */
  zoomAt(clientX: number, clientY: number, factor: number): void {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -(clientY - r.top) / r.height * 2 + 1), this.camera);
    const p = this.anchorOnBoard() ?? this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3()) ?? this.target.clone();
    const dist = this.camera.position.distanceTo(p), m = this.model, max = m ? Math.max(m.width, m.height) * 8 : 2000;
    const f = Math.min(max / Math.max(dist, 1e-3), Math.max(1.5 / Math.max(dist, 1e-3), factor));
    this.camera.position.sub(p).multiplyScalar(f).add(p); this.target.sub(p).multiplyScalar(f).add(p);
    this.dirty = true; this.movingUntil = performance.now() + 180;
  }
  /** Move the camera towards (factor < 1) or away from (> 1) its target. */
  zoomBy(factor: number): void {
    const d = this.camera.position.clone().sub(this.target), len = d.length() * factor;
    const m = this.model, max = m ? Math.max(m.width, m.height) * 8 : 2000;
    this.animateTo(this.target.clone().add(d.setLength(Math.min(max, Math.max(2, len)))), this.target.clone());
  }
  /** Pan by screen pixels (+x right, +y down), the board following the pointer. */
  panBy(dx: number, dy: number, animate = false): void {
    const dist = this.camera.position.distanceTo(this.target);
    // pointer deltas arrive in viewport pixels; the canvas's on-screen height is its bounding rect, which the interface
    // scale (body zoom) multiplies while clientHeight stays in CSS pixels — dividing by clientHeight ran the pan 25 % fast at 125 %
    const perPx = 2 * dist * Math.tan(this.camera.fov * Math.PI / 360) / Math.max(1, this.canvas.getBoundingClientRect().height);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 0), up = new THREE.Vector3().setFromMatrixColumn(this.camera.matrix, 1);
    const move = right.multiplyScalar(-dx * perPx).add(up.multiplyScalar(dy * perPx));
    if (animate) this.animateTo(this.camera.position.clone().add(move), this.target.clone().add(move));
    else { this.camera.position.add(move); this.target.add(move); this.dirty = true; this.movingUntil = performance.now() + 180; }
  }
  /** Whole board in view, keeping the current viewing angle. */
  fit(): void {
    const m = this.model; if (!m) return;
    const dir = this.camera.position.clone().sub(this.target).normalize();
    const span = Math.max(m.height, m.width / this.camera.aspect) * 1.2, dist = span / (2 * Math.tan(this.camera.fov * Math.PI / 360));
    this.animateTo(dir.multiplyScalar(dist), new THREE.Vector3());
  }
  /** What a plain left-drag does: orbit (default) or pan. */
  setLeftDrag(mode: 'orbit' | 'pan'): void { this.leftDrag = mode; }

  // ───────────── drag: turn about a pivot, pan, pinch ─────────────
  private pointers = new Map<number, { x: number; y: number }>();
  private drag: { mode: 'turn' | 'pan'; pivot: THREE.Vector3; spin?: number } | null = null;
  /** The last drag's spin sign: kept when a drag starts with the camera edge-on to the board, where facing is undecided. */
  private lastSpin = 1;
  private pinch: { dist: number; mid: [number, number] } | null = null;
  private onContextMenu = (e: Event) => e.preventDefault();
  /** Where turning pivots: the point pressed — a part's surface, or the board face under the
   *  pointer — else the selected part's centre, else the board centre. */
  private pivotAt(clientX: number, clientY: number): THREE.Vector3 {
    const r = this.canvas.getBoundingClientRect();
    this.ray.setFromCamera(new THREE.Vector2((clientX - r.left) / r.width * 2 - 1, -(clientY - r.top) / r.height * 2 + 1), this.camera);
    const a = this.anchorOnBoard(); if (a) return a;
    const onBoard = this.ray.ray.intersectPlane(new THREE.Plane(new THREE.Vector3(0, 1, 0), 0), new THREE.Vector3());
    if (onBoard && this.model && Math.abs(onBoard.x) < this.model.width && Math.abs(onBoard.z) < this.model.height) return onBoard;
    const sel = this.selectedPart !== null ? this.partByIndex.get(this.selectedPart) : undefined;
    return sel ? sel.box.getCenter(new THREE.Vector3()) : new THREE.Vector3();
  }
  /** Screen position (px in the canvas) of a world point — for tests. */
  screenOfWorld(x: number, y: number, z: number): [number, number] { const r = this.canvas.getBoundingClientRect(), v = new THREE.Vector3(x, y, z).project(this.camera); return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height]; }
  /** The last pivot a turn used — for tests. */
  lastPivot: [number, number, number] | null = null;
  private onPointerDown = (e: PointerEvent) => {
    // a primary touch landing means every earlier touch is gone: iOS can take a pointer back without a pointerup
    if (e.pointerType === 'touch' && e.isPrimary) { this.pointers.clear(); this.pinch = null; this.drag = null; }
    if (this.gesture) return; // the gesture stream owns this pinch; a finger down meanwhile must not start a drag against it
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    try { this.canvas.setPointerCapture(e.pointerId); } catch { /* pointer already gone */ }
    if (this.pointers.size === 2) { this.drag = null; this.pinch = this.pinchState(); return; }
    const panButton = e.button === 1 || (e.button === 2) === (this.leftDrag === 'orbit') || (e.button === 0 && e.shiftKey);
    const pivot = panButton ? new THREE.Vector3() : this.pivotAt(e.clientX, e.clientY);
    this.drag = { mode: panButton ? 'pan' : 'turn', pivot, spin: panButton ? undefined : this.spinSign(pivot) }; if (!panButton) this.lastPivot = [pivot.x, pivot.y, pivot.z];
    this.anim = null;
  };
  private pinchState() { const [a, b] = [...this.pointers.values()]; return { dist: Math.hypot(a.x - b.x, a.y - b.y), mid: [(a.x + b.x) / 2, (a.y + b.y) / 2] as [number, number] }; }
  private onPointerMove = (e: PointerEvent) => {
    const prev = this.pointers.get(e.pointerId); if (!prev) return;
    const dx = e.clientX - prev.x, dy = e.clientY - prev.y; prev.x = e.clientX; prev.y = e.clientY;
    if (this.pinch && this.pointers.size >= 2) {
      const now = this.pinchState();
      if (now.dist > 0 && this.pinch.dist > 0) this.zoomAt(now.mid[0], now.mid[1], this.pinch.dist / now.dist);
      this.panBy(now.mid[0] - this.pinch.mid[0], now.mid[1] - this.pinch.mid[1]);
      this.pinch = now; return;
    }
    if (!this.drag || (dx === 0 && dy === 0)) return;
    if (this.drag.mode === 'pan') this.panBy(dx, dy);
    else this.turnBy(dx, dy, this.drag.pivot, this.drag.spin);
  };
  private onPointerUp = (e: PointerEvent) => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size < 2) this.pinch = null;
    if (this.pointers.size === 0) this.drag = null;
    else if (this.pointers.size === 1 && !this.drag) this.drag = { mode: 'pan', pivot: new THREE.Vector3() }; // the finger still down goes back to panning, no lift needed
  };
  /** A cancelled or lost pointer is gone: drop it so a pinch cannot wedge with a ghost finger. */
  private onPointerCancel = (e: PointerEvent) => { this.onPointerUp(e); };
  private removeGestureListeners(): void { for (const ev of ['gesturestart', 'gesturechange', 'gestureend']) this.canvas.removeEventListener(ev, this.onGesture as EventListener); }
  /** WebKit's gesture stream (iPadOS trackpad and touch pinch): owns the pinch when the pointer stream has not seen
   *  a complete pair; zooms about the live midpoint and pans with its travel, scale relative to the previous event
   *  (a gesture's `scale` is cumulative; the anchor frozen at gesturestart was the old 2D bug). */
  private gesture: { scale: number; x: number; y: number } | null = null;
  private onGesture = (e: Event & { scale?: number; clientX?: number; clientY?: number }) => {
    e.preventDefault(); e.stopPropagation();
    if (this.pointers.size >= 2) return; // a complete pointer pair knows both fingers and already handles this pinch
    const x = e.clientX ?? 0, y = e.clientY ?? 0, scale = e.scale ?? 1;
    if (e.type === 'gesturestart') { this.gesture = { scale, x, y }; this.drag = null; this.pinch = null; this.anim = null; return; }
    if (!this.gesture) return;
    if (e.type === 'gesturechange') { if (scale > 0 && this.gesture.scale > 0) this.zoomAt(x, y, this.gesture.scale / scale); this.panBy(x - this.gesture.x, y - this.gesture.y); this.gesture = { scale, x, y }; return; }
    this.gesture = null; // gestureend: a finger still down pans from here
    if (this.pointers.size === 1) this.drag = { mode: 'pan', pivot: new THREE.Vector3() };
  };
  /** Turntable about `pivot`: a horizontal drag spins about the board's normal, a vertical drag
   *  tips about the screen's horizontal axis. Spinning about the camera's own axes (a trackball)
   *  builds up roll when the pointer moves in circles — the board tilted further and further.
   *  The tip is not clamped, so there is no pole to get stuck at; the whole camera frame turns
   *  about the pivot, so the pivot stays under the pointer. */
  /** Which way a horizontal drag spins the board about its normal, decided once when a drag starts (evaluated on every
   *  move it flipped the moment a tip carried the camera through the board's plane, 2026-11-16). The board turns about
   *  the pressed point, so the board on one side of it moves with the pointer and the board on the other side against
   *  it. The rule (the user's, 2026-11-16): the board nearest the viewer follows the pointer — the point a little way
   *  from the press towards the camera, measured in the board's plane, from above and from underneath alike. Looking
   *  straight at a face there is no nearer side; the board just below the press on screen stands in. The sign is found
   *  by trying a small turn and watching where that point goes on screen. */
  private spinSign(at: THREE.Vector3): number {
    const pivot = new THREE.Vector3().copy(at); // tests pass a plain {x, y, z}
    const r = this.canvas.getBoundingClientRect(), plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -pivot.y);
    const toScreen = (p: THREE.Vector3) => { const v = p.clone().project(this.camera); return [(v.x + 1) / 2 * r.width, (1 - v.y) / 2 * r.height]; };
    const toCam = this.camera.position.clone().sub(pivot), dist = toCam.length(); toCam.y = 0;
    let ref: THREE.Vector3 | null;
    if (toCam.length() > 0.08 * dist) ref = pivot.clone().addScaledVector(toCam.normalize(), 0.05 * dist);
    else {
      const ps = toScreen(pivot);
      this.ray.setFromCamera(new THREE.Vector2(ps[0] / r.width * 2 - 1, -Math.min(1, (ps[1] + 60) / r.height) * 2 + 1), this.camera);
      ref = this.ray.ray.intersectPlane(plane, new THREE.Vector3());
    }
    if (!ref) return this.lastSpin;
    // a camera turn by q about the pivot moves a fixed world point on screen as q⁻¹ applied to it would
    const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), 0.02).invert();
    const moved = ref.clone().sub(pivot).applyQuaternion(q).add(pivot);
    const dxs = toScreen(moved)[0] - toScreen(ref)[0];
    if (Math.abs(dxs) > 1e-3) this.lastSpin = dxs > 0 ? 1 : -1;
    return this.lastSpin;
  }
  turnBy(dx: number, dy: number, pivot: THREE.Vector3, spinSign?: number): void {
    const k = 0.006, upright = spinSign ?? this.spinSign(pivot);
    const spin = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 1, 0), dx * k * upright);
    const right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0).applyQuaternion(spin);
    right.y = 0; if (right.lengthSq() < 1e-8) right.set(1, 0, 0); right.normalize(); // keep the tip axis level, so no roll creeps in
    const q = new THREE.Quaternion().setFromAxisAngle(right, -dy * k).multiply(spin);
    this.camera.position.sub(pivot).applyQuaternion(q).add(pivot);
    this.target.sub(pivot).applyQuaternion(q).add(pivot);
    this.camera.up.applyQuaternion(q);
    this.camera.quaternion.premultiply(q); this.camera.updateMatrixWorld();
    this.dirty = true; this.movingUntil = performance.now() + 180;
  }
  /** In 3D a plain wheel / two-finger swipe pans and a pinch (ctrlKey) or ⌘/Ctrl+wheel zooms at the pointer; drag turns. */
  private onWheel = (e: WheelEvent) => {
    e.preventDefault(); e.stopImmediatePropagation();
    const k = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.canvas.getBoundingClientRect().height : 1;
    if (e.ctrlKey || e.metaKey) { this.zoomAt(e.clientX, e.clientY, Math.exp(e.deltaY * k * 0.004)); return; }
    if (e.shiftKey && !e.deltaX) this.panBy(-e.deltaY * k, 0); else this.panBy(-e.deltaX * k, -e.deltaY * k);
  };

  view(preset: View3DPreset, animate = true): void {
    const m = this.model; if (!m) return;
    // fit the board's long side to the view: the vertical extent that has to fit is the larger of
    // the height and the width over the aspect; an angled view foreshortens, so it can sit closer
    const span = Math.max(m.height, m.width / this.camera.aspect) * (preset === 'iso' ? 1.2 : preset === 'edge' ? 0.9 : 1.08);
    const dist = span / (2 * Math.tan(this.camera.fov * Math.PI / 360));
    // the user's Top is the +y face: the model builder puts the file's primary side there
    const top = preset === 'top' ? 1 : -1;
    // edge-on: 5° above the board's plane, the stack seen from its side (FlexBV's "Edge-On 85°")
    const to = preset === 'iso' ? new THREE.Vector3(-0.35, 0.75, 0.75).setLength(dist) : preset === 'edge' ? new THREE.Vector3(0, Math.sin(5 * Math.PI / 180), Math.cos(5 * Math.PI / 180)).setLength(dist) : new THREE.Vector3(0, top * dist, 0.001 * dist);
    const up = preset === 'iso' || preset === 'edge' ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(0, 0, -1); // straight at a face: the board's +y is screen-up
    if (animate) this.animateTo(to, new THREE.Vector3(), up);
    else { this.camera.position.copy(to); this.camera.up.copy(up); this.target.set(0, 0, 0); this.camera.lookAt(0, 0, 0); this.camera.updateMatrixWorld(); this.dirty = true; }
  }
  private animateTo(to: THREE.Vector3, target: THREE.Vector3, up?: THREE.Vector3): void {
    this.anim = { from: this.camera.position.clone(), to, tf: this.target.clone(), tt: target, t0: performance.now(), uf: this.camera.up.clone(), ut: up ?? this.camera.up.clone() };
  }

  // ───────────── queries ─────────────
  part(index: number): Board3DPart | undefined { return this.partByIndex.get(index)?.part; }
  /** Screen position (client px) of a part's centre — for tests and labels. */
  screenOf(index: number): [number, number] | null {
    const e = this.partByIndex.get(index); if (!e) return null;
    const v = e.box.getCenter(new THREE.Vector3()).project(this.camera), r = this.canvas.getBoundingClientRect();
    return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height];
  }
  /** 0 while a staged build is still running: tests and callers wait on this for a ready scene. */
  get drawnParts(): number { return this.building ? 0 : this.partByIndex.size; }
  private building = false;
  /** For tests: a scene point's client position, and a part's centre. */
  project(p: [number, number, number]): [number, number] { const v = new THREE.Vector3(...p).project(this.camera), r = this.canvas.getBoundingClientRect(); return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height]; }
  partCentre(i: number): [number, number, number] | null { const e = this.partByIndex.get(i); if (!e) return null; const c = e.box.getCenter(new THREE.Vector3()); return [c.x, c.y, c.z]; }
  /** Screen position (client px) of a pin's land on its face — for tests. */
  screenOfPin(part: number, pin: number): [number, number] | null {
    const pad = this.model?.pinPads(part)[pin]; if (!pad) return null;
    const side = pad.side === 'bottom' ? -1 : 1, v = new THREE.Vector3(pad.x, side * (TOP + 0.01), pad.z).project(this.camera), r = this.canvas.getBoundingClientRect();
    return [r.left + (v.x + 1) / 2 * r.width, r.top + (1 - v.y) / 2 * r.height];
  }
  /** What the selection drew, for tests: net-line segments, markers, outlines, lit lands. */
  selectionStats(): { netLineSegments: number; markers: number; outlines: number; litLands: number; ghosts: number; ghostsVisible: number } {
    let netLineSegments = 0, outlines = 0, litLands = 0;
    this.hlRoot.traverse(o => {
      if (o instanceof LineSegments2) { const n = (o.geometry.attributes.instanceStart?.count ?? 0); if (n === 12) outlines++; else netLineSegments += n; }
      else if (o instanceof THREE.Mesh && !(o instanceof LineSegments2) && o.renderOrder === 4) litLands += o.geometry.attributes.position.count / 6;
    });
    return { netLineSegments, markers: this.markers.length, outlines: outlines - this.ghostParts.length, litLands: Math.round(litLands), ghosts: this.ghostParts.length, ghostsVisible: this.ghostParts.filter(g => g.visible).length };
  }
  /** Camera distance and target, for tests. */
  cameraState(): { dist: number; target: [number, number, number]; pos: [number, number, number]; leftDrag: 'orbit' | 'pan'; roll: number } {
    const t = this.target, c = this.camera.position, right = new THREE.Vector3().setFromMatrixColumn(this.camera.matrixWorld, 0);
    return { dist: c.distanceTo(t), target: [t.x, t.y, t.z], pos: [c.x, c.y, c.z], leftDrag: this.leftDrag, roll: right.y };
  }

  private lastScene = { calls: 0, triangles: 0 };
  /** Draw calls and triangles of the last scene pass (not the blit), buffers, and the build time. */
  stats() {
    const i = this.renderer.info;
    let verts = 0; this.partsRoot.traverse(o => { if (o instanceof THREE.Mesh) verts += o.geometry.attributes.position.count; });
    return { calls: this.lastScene.calls, triangles: this.lastScene.triangles, geometries: i.memory.geometries, textures: i.memory.textures, partVertices: verts, buildMs: this.buildMs };
  }
  /** Frames actually delivered during a continuous `ms`-long orbit, paced by
   *  requestAnimationFrame like real use (no read-back stalls). */
  fps(ms = 2000, pixelRatio?: number, viaLow = false): Promise<{ fps: number; worstMs: number }> {
    const prevPr = this.renderer.getPixelRatio(); if (pixelRatio) { this.benchPr = pixelRatio; this.renderer.setPixelRatio(pixelRatio); this.resize(); }
    const r = this.camera.position.length(), t0 = performance.now(); let n = 0, last = t0, worst = 0;
    return new Promise(res => {
      const step = () => {
        const now = performance.now(); worst = Math.max(worst, now - last); last = now;
        if (now - t0 > ms) { if (pixelRatio) { this.benchPr = null; this.renderer.setPixelRatio(prevPr); this.resize(); } this.dirty = true; res({ fps: Math.round(n * 1000 / (now - t0)), worstMs: Math.round(worst) }); return; }
        const a = (now - t0) / ms * Math.PI * 2; this.camera.position.set(Math.cos(a) * r * 0.8, r * 0.55, Math.sin(a) * r * 0.8); this.camera.lookAt(this.target);
        this.renderVia(viaLow && this.lowRT ? this.lowRT : this.fullRT);
        n++; requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
  /** A real drag through the real loop: turns the camera a little every frame for `ms`, then lets it
   *  settle. Reports frame intervals during the drag and the longest interval around the stop (the
   *  full-resolution redraw plus whatever the switch costs). For measurement, not for the UI. */
  dragBench(ms = 2000): Promise<{ dragFps: number; dragWorstMs: number; settleMs: number; firstMoveMs: number }> {
    const t0 = performance.now(); let last = t0, worst = 0, n = 0, first = 0; const pivot = new THREE.Vector3();
    return new Promise(res => {
      const step = () => {
        const now = performance.now(); const dt = now - last; last = now;
        if (n === 1) first = dt; else if (n > 1) worst = Math.max(worst, dt);
        if (now - t0 > ms) {
          // stop: wait for the settle redraw, time the longest frame in the next 600 ms
          let sw = 0, sl = performance.now(); const t1 = sl;
          const tail = () => { const nw = performance.now(); sw = Math.max(sw, nw - sl); sl = nw; if (nw - t1 < 600) requestAnimationFrame(tail); else res({ dragFps: Math.round(n * 1000 / (now - t0)), dragWorstMs: Math.round(worst), settleMs: Math.round(sw), firstMoveMs: Math.round(first) }); };
          requestAnimationFrame(tail); return;
        }
        this.turnBy(3, 0, pivot); n++; requestAnimationFrame(step);
      };
      requestAnimationFrame(step);
    });
  }
  /** Orbit `frames` frames and time each one to completion (a 1-px read-back
   *  waits for the GPU). Median and p90 in ms. For measurement, not for the UI. */
  bench(frames = 60, pixelRatio?: number) {
    const prevPr = this.renderer.getPixelRatio(); if (pixelRatio) { this.benchPr = pixelRatio; this.renderer.setPixelRatio(pixelRatio); this.resize(); }
    const gl = this.renderer.getContext(), px = new Uint8Array(4), t: number[] = [];
    const r = this.camera.position.length(), base = Math.atan2(this.camera.position.z, this.camera.position.x);
    for (let k = 0; k < frames; k++) {
      const a = base + k * 2 * Math.PI / frames; this.camera.position.set(Math.cos(a) * r * 0.8, r * 0.55, Math.sin(a) * r * 0.8); this.camera.lookAt(this.target);
      const t0 = performance.now(); this.renderVia(this.fullRT); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); t.push(performance.now() - t0);
    }
    t.sort((x, y) => x - y); this.dirty = true;
    if (pixelRatio) { this.benchPr = null; this.renderer.setPixelRatio(prevPr); this.resize(); }
    return { median: +t[t.length >> 1].toFixed(2), p90: +t[Math.floor(t.length * 0.9)].toFixed(2), ...this.stats() };
  }

  // ───────────── loop ─────────────
  private resize(): void {
    // (also called on a resolution switch: setPixelRatio needs a setSize to take effect)
    const w = Math.max(1, this.host.clientWidth), h = Math.max(1, this.host.clientHeight);
    this.renderer.setSize(w, h, false); this.camera.aspect = w / h; this.camera.updateProjectionMatrix(); this.dirty = true;
    const lw = Math.max(1, Math.round(w * Math.min(1, this.fullPr) * this.lowCfg.scale)), lh = Math.max(1, Math.round(h * Math.min(1, this.fullPr) * this.lowCfg.scale));
    // a moving target only when it is smaller than the settled frame (a 1× display at scale 1 has no use for one)
    const wantLow = !this.movingFull && (this.fullPr > 1.01 || this.lowCfg.scale < 0.99);
    if (!wantLow) { this.lowRT?.dispose(); this.lowRT = null; }
    else if (!this.lowRT || this.lowRT.width !== lw || this.lowRT.height !== lh) {
      this.lowRT?.dispose();
      this.lowRT = Board3DRenderer.target(lw, lh, this.lowCfg.samples, this.lowCfg.half);
    }
    const fw = this.renderer.domElement.width, fh = this.renderer.domElement.height;
    if (!this.fullRT || this.fullRT.width !== fw || this.fullRT.height !== fh) {
      this.fullRT?.dispose();
      this.fullRT = Board3DRenderer.target(fw, fh, this.fullCfg.samples, this.fullCfg.half);
    }
    this.setPixelUniforms(this.renderer.domElement.width, this.renderer.domElement.height);
  }
  /** Screen-pixel sizes the shaders need (label fade, line widths, marker sizes) for a given target size. */
  private pixelScale = 1;
  private setPixelUniforms(w: number, h: number): void {
    for (const lm of this.labelMats) lm.uniforms.viewportH.value = h;
    if (this.stack) for (const L of this.stack.layers) for (const mat of Board3DRenderer.copperMats(L)) mat.uniforms.uViewportH.value = h;
    if (this.padShader) this.padShader.uniforms.uViewportH.value = h;
    for (const lm of this.lineMats) lm.resolution.set(w, h);
    const scale = h / this.renderer.domElement.height; // 1 at full resolution, 0.5 in the moving target at 2×
    if (scale !== this.pixelScale) { for (const mk of this.markers) { const mat = (mk as THREE.Points).material as THREE.PointsMaterial; if (mat?.size !== undefined) mat.size = mat.size / this.pixelScale * scale; } this.pixelScale = scale; }
  }
  /** The lit net's vias are at least a few pixels across at the current zoom (XZZ via pads are 0.13 mm): re-sized when
   *  the camera distance moves by a fifth. */
  private litViaMin = 0;
  private sizeLitVias(): void {
    if (!this.stack?.litVias?.visible) return;
    const h = Math.max(1, this.renderer.domElement.height); // device pixels; no layout read per frame
    const want = 5 * (window.devicePixelRatio || 1) * this.camera.position.distanceTo(this.target) * Math.tan(this.camera.fov * Math.PI / 360) / h;
    if (Math.abs(want - this.litViaMin) > this.litViaMin * 0.2) { this.litViaMin = want; this.applyLitVias(); }
  }
  /** 0 = full light, 1 = dimmed around a lit net; dimNow follows dimTarget over ~200 ms. */
  private dimTarget = 0; private dimNow = 0;
  /** Part bodies' ghost strength while the parts fade out around a lit net (1 = solid, 0.16 = ghost). */
  private ghostNow = 1; private ghostTarget = 1;
  private applyDim(): void {
    const k = this.dimNow, f = 1 - 0.7 * k;
    this.key.intensity = 1.3 * f; this.under.intensity = 0.9 * f; this.hemi.intensity = 0.45 * f; this.scene.environmentIntensity = 0.4 * f;
    for (const lm of this.labelMats) lm.uniforms.dim.value = 1 - 0.45 * k;
    const st = this.stack, look = this.settings.boardLook;
    if (st && (look === 'tan' || look === 'smoke')) {
      const a = new THREE.Color(look === 'tan' ? 0x6e6448 : 0x24272c), b = new THREE.Color(look === 'tan' ? 0x1c1a14 : 0x15171a), c = a.lerp(b, k);
      for (const sl of st.slices) for (const mat of sl.mesh.material as THREE.MeshStandardMaterial[]) mat.color.copy(c);
    }
  }
  /** One step of the selection fades; true while either is still moving. */
  private stepFades(dt: number): boolean {
    let moving = false; const step = Math.min(1, dt / 200);
    if (this.dimNow !== this.dimTarget) { const d = this.dimTarget - this.dimNow; this.dimNow = Math.abs(d) <= step ? this.dimTarget : this.dimNow + Math.sign(d) * step; this.applyDim(); moving = true; }
    if (this.ghostNow !== this.ghostTarget) {
      const d = this.ghostTarget - this.ghostNow, st2 = step * 0.84; this.ghostNow = Math.abs(d) <= st2 ? this.ghostTarget : this.ghostNow + Math.sign(d) * st2;
      for (const g of this.ghostMats.values()) g.opacity = this.ghostNow;
      if (this.ghostNow === 1 && this.ghostTarget === 1) this.swapPartMaterials('solid');
      moving = true;
    }
    return moving;
  }
  private lastTick = 0;
  private tick(): void {
    const now0 = performance.now(), dt = this.lastTick ? now0 - this.lastTick : 16; this.lastTick = now0;
    if (this.stepFades(dt)) this.dirty = true;
    this.sizeLitVias();
    if (this.anim) {
      const k = Math.min(1, (performance.now() - this.anim.t0) / 450), e = 1 - Math.pow(1 - k, 3);
      this.camera.position.lerpVectors(this.anim.from, this.anim.to, e); this.target.lerpVectors(this.anim.tf, this.anim.tt, e);
      this.camera.up.lerpVectors(this.anim.uf, this.anim.ut, e).normalize(); this.camera.lookAt(this.target); this.camera.updateMatrixWorld();
      if (k >= 1) { this.anim = null; this.movingUntil = performance.now() + 180; } this.dirty = true;
    }
    // the lit net's vias flash: on 350 ms, dim 350 ms — a timed toggle that marks the frame dirty only when it flips, so a
    // big board redraws a few times a second for it, not sixty. It must run before the clean-frame early return below,
    // or a settled scene never flips it (the vias froze once the view stopped moving, 2026-11-17).
    // the lit net's vias flash three times when the net lights, then stay at full strength: a flash forces a full redraw
    // of the scene each time it flips, which on a big board was two whole-scene renders a second for as long as a net
    // stayed lit (2026-12-14)
    if (this.stack?.litVias?.visible) { const mat = this.stack.litVias.material as THREE.MeshBasicMaterial; const peak = Math.min(1, this.settings.viaOpacity * 4) /* the Via opacity setting scales them; its 25 % default is full */, age = performance.now() - this.litSince, want = age > 2100 || Math.floor(age / 350) % 2 === 0 ? peak : peak * 0.3; if (mat.opacity !== want) { mat.opacity = want; this.dirty = true; } }
    const now = performance.now(), moving = this.benchPr === null && (this.anim !== null || now < this.movingUntil);
    // draw when something changed; and once more at full resolution when a move has ended
    if (!this.dirty && (moving || !this.settledLow)) return;
    this.dirty = false;
    this.updateXray();
    const fromAbove = this.camera.position.y >= this.target.y;
    for (const mk of this.markers) mk.visible = (mk.userData.face === 'top') === fromAbove;
    for (const gh of this.ghostParts) gh.visible = (gh.userData.face === 'top') !== fromAbove; // the face the camera does not see
    if (this.ghostMode === 'disco' && this.ghostParts.length) {
      const k = 0.55 + 0.45 * Math.sin(performance.now() / 180); // pulse
      for (const gh of this.ghostParts) gh.traverse(o => { const mat = (o as THREE.Mesh).material as THREE.Material | undefined; if (mat && 'opacity' in mat) mat.opacity = (o instanceof LineSegments2 ? 0.7 : 0.22) * k; });
      this.dirty = true;
    }
    if (moving && this.lowRT) { this.renderVia(this.lowRT); this.settledLow = true; }
    else { this.renderVia(this.fullRT); this.settledLow = false; }
  }
  /** An 8-bit target stores sRGB-encoded (SRGB8_ALPHA8: the GPU encodes on write and decodes on read),
   *  so the dark board does not band the way 8-bit linear would; half-float stays linear. 4× MSAA
   *  half-float at 6.4 MP was 30 ms a frame, 8-bit 21 ms, for the same picture. */
  private static target(w: number, h: number, samples: number, half: boolean): THREE.WebGLRenderTarget {
    // stencil: the copper passes paint each pixel once per pass (see copperMaterial)
    const rt = new THREE.WebGLRenderTarget(w, h, { type: half ? THREE.HalfFloatType : THREE.UnsignedByteType, samples, depthBuffer: true, stencilBuffer: true });
    if (!half) rt.texture.colorSpace = THREE.SRGBColorSpace;
    return rt;
  }
  /** One frame: the scene into `rt` (linear, no tone mapping — three applies those only on the
   *  canvas), then the target onto the canvas through one quad, which tone-maps and converts. */
  private renderVia(rt: THREE.WebGLRenderTarget | null): void {
    if (!rt) { this.setPixelUniforms(this.renderer.domElement.width, this.renderer.domElement.height); this.renderer.render(this.scene, this.camera); return; }
    this.setPixelUniforms(rt.width, rt.height);
    this.renderer.setRenderTarget(rt); this.renderer.render(this.scene, this.camera);
    this.lastScene = { calls: this.renderer.info.render.calls, triangles: this.renderer.info.render.triangles }; // before the blit resets them
    this.renderer.setRenderTarget(null);
    if (this.blitMat.map !== rt.texture) { this.blitMat.map = rt.texture; this.blitMat.needsUpdate = true; }
    this.renderer.render(this.blitScene, this.blitCam);
  }
  /** Render the moving-resolution pass once now: it needs its own compiled shaders (no tone mapping,
   *  linear output into the target), and compiling them on the first drag was a 1.7 s stall. */
  private warmLowPass(): void {
    if (this.lowRT) this.renderVia(this.lowRT);
    this.renderVia(this.fullRT); this.dirty = true;
  }
  /** The last frame on screen is the moving-resolution one: redraw at full resolution once settled. */
  private settledLow = false;
  dispose(): void {
    this.disposed = true; cancelAnimationFrame(this.raf); this.canvas.removeEventListener('wheel', this.onWheel, { capture: true }); this.ro.disconnect();
    for (const [ev, fn] of [['pointerdown', this.onPointerDown], ['pointermove', this.onPointerMove], ['pointerup', this.onPointerUp], ['pointercancel', this.onPointerCancel], ['lostpointercapture', this.onPointerCancel], ['contextmenu', this.onContextMenu]] as const) this.canvas.removeEventListener(ev, fn as EventListener);
    for (const root of [this.boardRoot, this.partsRoot, this.pickRoot, this.hlRoot, this.labelRoot]) disposeTree(root);
    this.removeGestureListeners();
    this.lowRT?.dispose(); this.fullRT?.dispose(); this.blitMat.dispose(); this.padMaterial?.dispose();
    this.renderer.dispose(); this.renderer.forceContextLoss(); this.canvas.remove();
  }
}

/** Round sprites for constant-size markers (a dot for net lands, a ring for the picked pin). Made
 *  once and shared: a selection is redrawn often, and a texture per redraw leaked. Never disposed. */
const MARKER_TEX: Partial<Record<'dot' | 'ring', THREE.CanvasTexture>> = {};
function markerTexture(kind: 'dot' | 'ring'): THREE.CanvasTexture {
  let t = MARKER_TEX[kind]; if (t) return t;
  const c = document.createElement('canvas'); c.width = c.height = 64; const g = c.getContext('2d')!;
  g.fillStyle = g.strokeStyle = '#fff';
  if (kind === 'dot') { g.beginPath(); g.arc(32, 32, 22, 0, Math.PI * 2); g.fill(); }
  else { g.lineWidth = 7; g.beginPath(); g.arc(32, 32, 24, 0, Math.PI * 2); g.stroke(); }
  t = new THREE.CanvasTexture(c); MARKER_TEX[kind] = t; return t;
}

function disposeTree(root: THREE.Object3D): void {
  root.traverse(o => {
    if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments || o instanceof THREE.Points) {
      o.geometry.dispose();
      const mats = Array.isArray(o.material) ? o.material : [o.material];
      for (const m of mats) {
        const map = (m as THREE.MeshStandardMaterial).map; if (map && !isMarkerTexture(map)) map.dispose();
        if (m instanceof THREE.ShaderMaterial) (m.uniforms.map?.value as THREE.Texture | undefined)?.dispose();
        if (!SHARED.has(m)) m.dispose();
      }
    }
  });
  root.clear();
}
// part-model materials are module-wide and shared between views: never dispose them
/** The 2D view's ghosts are 0x44ccff; a step deeper here, so they stay apart from a cyan net. */
const GHOST_BLUE = 0x3d9bff;

/** Ground, by the user's pin-group rules (the same test the 2D view's ghosts and net lines use), with GND as a floor. */
const isGround = (net: string) => isGroundNet(renderSettingsStore.settings, net) || /^(A|D|P)?GND/i.test(net);

/** ENIG lands: gold, matt — a bare pad on a real board is dull, not a mirror. */
// polygon offset beyond the face's (−1): at a grazing tilt the face's offset put it in front of a land 8 µm above it
const PAD_MAT = new THREE.MeshStandardMaterial({ color: 0xc99a3c, metalness: 0.75, roughness: 0.55, envMapIntensity: 0.5, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
const SHARED = new Set<THREE.Material>([...Object.values(MAT), PAD_MAT]);
const isMarkerTexture = (t: THREE.Texture) => Object.values(MARKER_TEX).includes(t as THREE.CanvasTexture);
