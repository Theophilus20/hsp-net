/**
 * The agent society, in 3D.
 *
 *   off-chain lane : five voxel "pixel agents", each with a wireframe brain wired into its body
 *   brain wires    : curved neural filaments between brains — HSP payments fly along them
 *   chain floor    : hex-tiled HashKey Chain layer with RiskGovernor + AgentVault monoliths
 *   hash chain     : every journal entry adds a block to a visible chain on the floor
 *
 * Imperative class driven by the React wrapper; renders only while visible.
 */
import * as THREE from "three";
import { OrbitControls } from "three/examples/jsm/controls/OrbitControls.js";
import { CSS2DRenderer, CSS2DObject } from "three/examples/jsm/renderers/CSS2DRenderer.js";

export type Role = "treasury" | "signal" | "risk" | "execution" | "settlement";
export type Node3D = Role | "governor" | "vault";

interface Palette {
  agents: Record<Role, number>;
  floor: number;
  floorHi: number;
  wire: number;
  monolith: number;
  edge: number;
  bad: number;
  fog: number;
  additive: boolean;
}

const DARK: Palette = {
  agents: { treasury: 0xc3c2b7, signal: 0x3987e5, risk: 0xd95926, execution: 0x199e70, settlement: 0xc98500 },
  floor: 0x1a1a16, floorHi: 0x2a2a23, wire: 0x55554a, monolith: 0x2a2a24, edge: 0xf0efec, bad: 0xd03b3b, fog: 0x161613, additive: true,
};
const LIGHT: Palette = {
  agents: { treasury: 0x52514e, signal: 0x2a78d6, risk: 0xeb6834, execution: 0x1baf7a, settlement: 0xeda100 },
  floor: 0xe9e7e0, floorHi: 0xdcd9cf, wire: 0xa9a69b, monolith: 0xefede6, edge: 0x2a2a26, bad: 0xd03b3b, fog: 0xf7f6f2, additive: false,
};

// 7×6 voxel sprites (X body, O eye, A arm, L leg) — each agent gets its own silhouette
const SPRITES: Record<Role, string[]> = {
  treasury: [".XXXXX.", "XXXXXXX", "XOXXXOX", "XXXXXXX", "XXXXXXX", ".L...L."],
  signal: ["..XXX..", ".XXXXX.", "XXOXOXX", "AXXXXXA", ".XXXXX.", ".L...L."],
  risk: ["XXXXXXX", "XXXXXXX", "XOXXXOX", "XXXXXXX", ".XXXXX.", "..L.L.."],
  execution: [".XXXXX.", "XXXXXXX", "XXOXOXX", "AXXXXXA", "AXXXXXA", ".L...L."],
  settlement: ["..XXX..", ".XXXXX.", "XXOXOXX", "XXXXXXX", ".XXXXX.", ".L...L."],
};

const ROLES: Role[] = ["treasury", "signal", "risk", "execution", "settlement"];
const V = 0.19; // voxel size

interface Agent {
  role: Role;
  group: THREE.Group;
  body: THREE.InstancedMesh;
  brain: THREE.Group;
  core: THREE.Mesh;
  halo: THREE.Sprite;
  cage: THREE.LineSegments;
  label: CSS2DObject;
  pulse: number;
  base: THREE.Vector3;
}

interface Packet {
  curve: THREE.CatmullRomCurve3;
  mesh: THREE.Mesh;
  glow: THREE.Sprite;
  label?: CSS2DObject;
  t0: number;
  dur: number;
}

export interface Labels {
  names: Record<Node3D, string>;
  subs: Record<Node3D, string>;
  offchain: string;
  onchain: string;
  journal: string;
}

let glowTex: THREE.Texture | null = null;
function glowTexture() {
  if (glowTex) return glowTex;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const g = c.getContext("2d")!;
  const r = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  r.addColorStop(0, "rgba(255,255,255,1)");
  r.addColorStop(0.25, "rgba(255,255,255,.55)");
  r.addColorStop(1, "rgba(255,255,255,0)");
  g.fillStyle = r;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

export class SocietyScene {
  private renderer: THREE.WebGLRenderer;
  private css: CSS2DRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(32, 1, 0.1, 200);
  private controls: OrbitControls;
  private clock = new THREE.Clock();
  private pal: Palette = DARK;
  private agents = new Map<Role, Agent>();
  private mono = new Map<"governor" | "vault", { group: THREE.Group; body: THREE.Mesh; edges: THREE.LineSegments; label: CSS2DObject; pulse: number; top: THREE.Vector3 }>();
  private wires: Array<{ key: string; line: THREE.Line; kind: "pay" | "call" }> = [];
  private floor!: THREE.InstancedMesh;
  private floorColors: THREE.Color[] = [];
  private chainBlocks: THREE.Mesh[] = [];
  private chainLinks: THREE.Line[] = [];
  private chainGroup = new THREE.Group();
  private chainLabel?: CSS2DObject;
  private packets: Packet[] = [];
  private raf = 0;
  private visible = true;
  private reduced = false;
  private laneLabels: CSS2DObject[] = [];
  private vaultOrbit = new THREE.Group();
  private disposed = false;

  private compact: boolean;

  constructor(private host: HTMLElement, labels: Labels, theme: "dark" | "light", reduced: boolean, compact = false) {
    this.compact = compact;
    this.reduced = reduced;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, powerPreference: "high-performance" });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.domElement.className = "society-canvas";
    host.appendChild(this.renderer.domElement);
    this.css = new CSS2DRenderer();
    this.css.domElement.className = "society-labels";
    host.appendChild(this.css.domElement);

    this.camera.position.set(0, 3.4, 15.5);
    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(0, compact ? -1.75 : -1.1, 0.4);
    this.controls.enableZoom = false; // never hijack page scroll
    this.controls.enablePan = false;
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.08;
    this.controls.minPolarAngle = Math.PI * 0.28;
    this.controls.maxPolarAngle = Math.PI * 0.5;
    this.controls.minAzimuthAngle = -0.45; // ±26°: still clearly 3D, without bunching the agents at the edges
    this.controls.maxAzimuthAngle = 0.45;
    this.controls.autoRotate = !reduced;
    this.controls.autoRotateSpeed = 0.35;
    this.renderer.domElement.style.touchAction = "pan-y"; // vertical swipes still scroll the page on mobile

    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404040, 1.6));
    const key = new THREE.DirectionalLight(0xffffff, 1.6);
    key.position.set(4, 9, 7);
    this.scene.add(key);

    this.build(labels);
    this.setTheme(theme);
    this.resize();
    this.loop();
  }

  // ───────────────────────────── build ─────────────────────────────

  private agentPos(i: number) {
    const x = (i - 2) * (this.compact ? 2.25 : 3.1);
    return new THREE.Vector3(x, 0.15, -Math.abs(x) * 0.18);
  }

  private build(labels: Labels) {
    // ── chain floor: hex tiles ──
    const hex = new THREE.CylinderGeometry(0.5, 0.5, 0.08, 6);
    const cols = 22, rows = 11;
    this.floor = new THREE.InstancedMesh(hex, new THREE.MeshStandardMaterial({ roughness: 0.9, metalness: 0.05 }), cols * rows);
    const m = new THREE.Matrix4();
    let n = 0;
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const x = (c - cols / 2) * 0.88 + (r % 2 ? 0.44 : 0);
        const z = (r - rows / 2) * 0.76 + 0.6;
        const y = -3.25 - Math.random() * 0.04;
        m.makeRotationY(Math.PI / 6);
        m.setPosition(x, y, z);
        this.floor.setMatrixAt(n, m);
        this.floorColors.push(new THREE.Color());
        n++;
      }
    }
    this.scene.add(this.floor);

    // ── agents ──
    ROLES.forEach((role, i) => {
      const a = this.makeAgent(role, this.agentPos(i));
      a.label.element.innerHTML = `<b>${labels.names[role]}</b><span class="lbl-num" data-role="${role}"></span><i>${labels.subs[role]}</i>`;
      this.agents.set(role, a);
    });

    // ── monoliths ──
    this.makeMonolith("governor", new THREE.Vector3(this.compact ? -1.2 : -1.55, -3.2, 1.1), 0.72, 1.35, labels);
    this.makeMonolith("vault", new THREE.Vector3(this.compact ? 2.2 : 3.1, -3.2, 1.1), 0.62, 1.1, labels);
    // vault: 9 orbiting cubes = 9 hard invariants
    for (let i = 0; i < 9; i++) {
      const cube = new THREE.Mesh(new THREE.BoxGeometry(0.11, 0.11, 0.11), new THREE.MeshStandardMaterial({ roughness: 0.4 }));
      const ang = (i / 9) * Math.PI * 2;
      cube.position.set(Math.cos(ang) * 0.95, 0, Math.sin(ang) * 0.95);
      this.vaultOrbit.add(cube);
    }
    this.vaultOrbit.position.set(this.compact ? 2.2 : 3.1, -2.55, 1.1);
    this.scene.add(this.vaultOrbit);

    // hash chain lane extends from the governor
    // the hash chain gets its own lane along the BACK edge of the chain floor — never under the contract labels
    this.chainGroup.position.set(0, -3.08, -3.1);
    this.scene.add(this.chainGroup);

    // ── static wires ──
    const pays: Array<[Role, Role]> = [["treasury", "signal"], ["signal", "risk"], ["execution", "settlement"]];
    for (const [a, b] of pays) this.addWire(`${a}>${b}`, this.payCurve(a, b), "pay");
    this.addWire("signal>governor", this.callCurve("signal", "governor"), "call");
    this.addWire("risk>governor", this.callCurve("risk", "governor"), "call");
    this.addWire("execution>vault", this.callCurve("execution", "vault"), "call");
    this.addWire("settlement>governor", this.callCurve("settlement", "governor"), "call");
    this.addWire("vault>governor", this.sideCurve(), "call");

    // lane labels
    const mk = (txt: string, pos: THREE.Vector3) => {
      const el = document.createElement("div");
      el.className = "lane-tag";
      el.textContent = txt;
      const o = new CSS2DObject(el);
      o.position.copy(pos);
      this.scene.add(o);
      this.laneLabels.push(o);
    };
    mk(labels.offchain, new THREE.Vector3(-7.6, 2.3, -1));
    mk(labels.onchain, new THREE.Vector3(-7.6, -2.6, 1));
    const cl = document.createElement("div");
    cl.className = "lane-tag chain-tag";
    cl.textContent = labels.journal;
    this.chainLabel = new CSS2DObject(cl);
    this.chainLabel.center.set(1, 0.5); // right-aligned to the start of the chain
    this.scene.add(this.chainLabel);
  }

  private makeAgent(role: Role, pos: THREE.Vector3): Agent {
    const group = new THREE.Group();
    group.position.copy(pos);
    const rows = SPRITES[role];
    const cells: Array<{ x: number; y: number; z: number; kind: string }> = [];
    rows.forEach((row, ry) => {
      [...row].forEach((ch, cx) => {
        if (ch === ".") return;
        const depth = ch === "L" || ch === "A" ? 1 : 3;
        for (let dz = 0; dz < depth; dz++) cells.push({ x: (cx - 3) * V, y: (rows.length - ry) * V, z: (dz - (depth - 1) / 2) * V, kind: ch });
      });
    });
    const body = new THREE.InstancedMesh(new THREE.BoxGeometry(V * 0.92, V * 0.92, V * 0.92), new THREE.MeshStandardMaterial({ roughness: 0.55, metalness: 0.1 }), cells.length);
    const mm = new THREE.Matrix4();
    cells.forEach((c, i) => {
      mm.makeTranslation(c.x, c.y, c.z);
      body.setMatrixAt(i, mm);
      body.setColorAt(i, new THREE.Color(c.kind === "O" ? 0xffffff : 0xffffff));
    });
    body.userData.cells = cells;
    group.add(body);

    // brain: wireframe icosahedron cage + glowing core, floating above the head
    const brain = new THREE.Group();
    const headTop = (rows.length + 1) * V;
    brain.position.set(0, headTop + 0.5, 0);
    const cage = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.IcosahedronGeometry(0.38, 1)), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.9 }));
    const core = new THREE.Mesh(new THREE.IcosahedronGeometry(0.16, 2), new THREE.MeshBasicMaterial());
    const halo = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), transparent: true, depthWrite: false }));
    halo.scale.setScalar(1.4);
    brain.add(cage, core, halo);
    // neurons around the cage
    const npos: number[] = [];
    for (let i = 0; i < 24; i++) {
      const v = new THREE.Vector3().randomDirection().multiplyScalar(0.38 + Math.random() * 0.14);
      npos.push(v.x, v.y, v.z);
    }
    const neurons = new THREE.Points(new THREE.BufferGeometry().setAttribute("position", new THREE.Float32BufferAttribute(npos, 3)), new THREE.PointsMaterial({ size: 0.035, transparent: true, opacity: 0.85 }));
    neurons.userData.isNeuron = true;
    brain.add(neurons);
    group.add(brain);

    // brain wires: three filaments from the brain down into the head
    for (const dx of [-0.16, 0, 0.16]) {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(dx * 0.6, headTop + 0.22, 0),
        new THREE.Vector3(dx * 1.4, headTop + 0.06, 0.05),
        new THREE.Vector3(dx, headTop - V * 0.5, 0.02),
      ]);
      const wire = new THREE.Line(new THREE.BufferGeometry().setFromPoints(curve.getPoints(16)), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.8 }));
      wire.userData.isBrainWire = true;
      group.add(wire);
    }

    const el = document.createElement("div");
    el.className = `agent-tag role-${role}`;
    const label = new CSS2DObject(el);
    label.position.set(0, -0.12, 0);
    group.add(label);

    this.scene.add(group);
    return { role, group, body, brain, core, halo, cage, label, pulse: 0, base: pos.clone() };
  }

  private makeMonolith(id: "governor" | "vault", pos: THREE.Vector3, r: number, h: number, labels: Labels) {
    const group = new THREE.Group();
    group.position.copy(pos);
    const geo = new THREE.CylinderGeometry(r * 0.82, r, h, 6);
    const body = new THREE.Mesh(geo, new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.25, transparent: true, opacity: 0.9 }));
    body.position.y = h / 2;
    const edges = new THREE.LineSegments(new THREE.EdgesGeometry(geo), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.85 }));
    edges.position.copy(body.position);
    group.add(body, edges);
    // rune ring
    const ring = new THREE.LineLoop(new THREE.BufferGeometry().setFromPoints(new THREE.Path().absarc(0, 0, r * 1.18, 0, Math.PI * 2, false).getPoints(6).map((p) => new THREE.Vector3(p.x, 0, p.y))), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.5 }));
    ring.position.y = 0.06;
    group.add(ring);
    const el = document.createElement("div");
    el.className = "mono-tag";
    el.innerHTML = `<b>${labels.names[id]}</b><i>${labels.subs[id]}</i>`;
    const label = new CSS2DObject(el);
    label.position.set(0, -0.32, 0);
    group.add(label);
    this.scene.add(group);
    this.mono.set(id, { group, body, edges, label, pulse: 0, top: new THREE.Vector3(pos.x, pos.y + h + 0.05, pos.z) });
  }

  private brainPos(r: Role) {
    const a = this.agents.get(r)!;
    return a.group.position.clone().add(a.brain.position);
  }
  private payCurve(a: Role, b: Role) {
    const A = this.brainPos(a), B = this.brainPos(b);
    const mid = A.clone().lerp(B, 0.5).add(new THREE.Vector3(0, 1.35, -0.35));
    return new THREE.CatmullRomCurve3([A, A.clone().lerp(mid, 0.6).add(new THREE.Vector3(0, 0.25, 0)), mid, B.clone().lerp(mid, 0.6).add(new THREE.Vector3(0, 0.25, 0)), B]);
  }
  private callCurve(a: Role, m: "governor" | "vault") {
    const A = this.agents.get(a)!.group.position.clone().add(new THREE.Vector3(0, -0.05, 0));
    const B = this.mono.get(m)!.top.clone();
    const c1 = A.clone().add(new THREE.Vector3(0, -1.3, 0.4));
    const c2 = B.clone().add(new THREE.Vector3(0, 1.1, 0));
    return new THREE.CatmullRomCurve3([A, c1, c2, B], false, "centripetal");
  }
  private sideCurve() {
    const A = this.mono.get("vault")!.top.clone().add(new THREE.Vector3(-0.6, -0.9, 0));
    const B = this.mono.get("governor")!.top.clone().add(new THREE.Vector3(0.7, -0.7, 0));
    return new THREE.CatmullRomCurve3([A, A.clone().lerp(B, 0.5).add(new THREE.Vector3(0, 0.35, 0.3)), B]);
  }

  private addWire(key: string, curve: THREE.Curve<THREE.Vector3>, kind: "pay" | "call") {
    const geo = new THREE.BufferGeometry().setFromPoints(curve.getPoints(64));
    const mat = kind === "pay"
      ? new THREE.LineDashedMaterial({ dashSize: 0.12, gapSize: 0.1, transparent: true, opacity: 0.7 })
      : new THREE.LineBasicMaterial({ transparent: true, opacity: 0.45 });
    const line = new THREE.Line(geo, mat);
    if (kind === "pay") line.computeLineDistances();
    line.userData.curve = curve;
    this.scene.add(line);
    this.wires.push({ key, line, kind });
  }

  // ───────────────────────────── public API ─────────────────────────────

  setTheme(theme: "dark" | "light") {
    this.pal = theme === "dark" ? DARK : LIGHT;
    const p = this.pal;
    const d = this.camera.position.distanceTo(this.controls?.target ?? new THREE.Vector3());
    this.scene.fog = new THREE.Fog(p.fog, Math.max(16, d * 0.95), Math.max(34, d * 2.2));
    for (const a of this.agents.values()) {
      const col = new THREE.Color(p.agents[a.role]);
      const cells = a.body.userData.cells as Array<{ kind: string }>;
      cells.forEach((c, i) => a.body.setColorAt(i, c.kind === "O" ? new THREE.Color(theme === "dark" ? 0xffffff : 0x111111) : col));
      a.body.instanceColor!.needsUpdate = true;
      (a.cage.material as THREE.LineBasicMaterial).color.copy(col);
      (a.core.material as THREE.MeshBasicMaterial).color.copy(col).offsetHSL(0, 0, theme === "dark" ? 0.15 : -0.05);
      const hm = a.halo.material as THREE.SpriteMaterial;
      hm.color.copy(col);
      hm.blending = p.additive ? THREE.AdditiveBlending : THREE.NormalBlending;
      hm.opacity = p.additive ? 0.55 : 0.28;
      a.group.traverse((o) => {
        if (o.userData.isBrainWire) ((o as THREE.Line).material as THREE.LineBasicMaterial).color.copy(col);
        if (o.userData.isNeuron) ((o as THREE.Points).material as THREE.PointsMaterial).color.copy(col);
      });
    }
    for (const m of this.mono.values()) {
      (m.body.material as THREE.MeshStandardMaterial).color.set(p.monolith);
      (m.edges.material as THREE.LineBasicMaterial).color.set(p.edge);
      m.group.traverse((o) => {
        if (o instanceof THREE.LineLoop) (o.material as THREE.LineBasicMaterial).color.set(p.edge);
      });
    }
    this.vaultOrbit.children.forEach((c) => ((c as THREE.Mesh).material as THREE.MeshStandardMaterial).color.set(p.agents.execution));
    for (const w of this.wires) {
      const mat = w.line.material as THREE.LineBasicMaterial;
      mat.color.set(p.wire);
    }
    for (let i = 0; i < this.floorColors.length; i++) {
      this.floorColors[i].set(p.floor).lerp(new THREE.Color(p.floorHi), Math.random() * 0.6);
      this.floor.setColorAt(i, this.floorColors[i]);
    }
    this.floor.instanceColor!.needsUpdate = true;
    for (const b of this.chainBlocks) this.colorBlock(b);
    for (const l of this.chainLinks) (l.material as THREE.LineBasicMaterial).color.set(p.wire);
  }

  setReduced(r: boolean) {
    this.reduced = r;
    this.controls.autoRotate = !r;
  }

  setLabels(labels: Labels, nets: Partial<Record<Role, number>>) {
    for (const [role, a] of this.agents) a.label.element.innerHTML = `<b>${labels.names[role]}</b><span class="lbl-num">${fmtUsd(nets[role] ?? 0)}</span><i>${labels.subs[role]}</i>`;
    for (const [id, m] of this.mono) m.label.element.innerHTML = `<b>${labels.names[id]}</b><i>${labels.subs[id]}</i>`;
    this.laneLabels[0].element.textContent = labels.offchain;
    this.laneLabels[1].element.textContent = labels.onchain;
    if (this.chainLabel) this.chainLabel.element.textContent = labels.journal;
  }

  setNets(nets: Partial<Record<Role, number>>) {
    for (const [role, a] of this.agents) {
      const el = a.label.element.querySelector(".lbl-num");
      if (el) el.textContent = fmtUsd(nets[role] ?? 0);
    }
  }

  pulse(node: Node3D, bad = false) {
    const a = this.agents.get(node as Role);
    if (a) {
      a.pulse = 1;
      a.core.userData.bad = bad;
    }
    const m = this.mono.get(node as "governor" | "vault");
    if (m) m.pulse = 1;
  }

  /** Fires a packet along a brain wire (payments) or a call wire (on-chain calls). */
  packet(key: string, color: Role | "bad" | "neutral", label?: string) {
    const w = this.wires.find((x) => x.key === key);
    if (!w) return;
    const curve = w.line.userData.curve as THREE.CatmullRomCurve3;
    const col = color === "bad" ? this.pal.bad : color === "neutral" ? this.pal.edge : this.pal.agents[color];
    const mesh = new THREE.Mesh(new THREE.SphereGeometry(w.kind === "pay" ? 0.09 : 0.075, 16, 12), new THREE.MeshBasicMaterial({ color: col }));
    const glow = new THREE.Sprite(new THREE.SpriteMaterial({ map: glowTexture(), color: col, transparent: true, depthWrite: false, blending: this.pal.additive ? THREE.AdditiveBlending : THREE.NormalBlending, opacity: this.pal.additive ? 0.9 : 0.45 }));
    glow.scale.setScalar(0.75);
    mesh.add(glow);
    let lbl: CSS2DObject | undefined;
    if (label) {
      const el = document.createElement("div");
      el.className = `packet-tag ${color === "bad" ? "bad" : ""}`;
      el.textContent = label;
      lbl = new CSS2DObject(el);
      lbl.position.set(0, 0.22, 0);
      mesh.add(lbl);
    }
    this.scene.add(mesh);
    (w.line.material as THREE.LineBasicMaterial).opacity = 1;
    this.packets.push({ curve, mesh, glow, label: lbl, t0: performance.now(), dur: w.kind === "pay" ? 1500 : 1250 });
    if (this.packets.length > 30) this.killPacket(this.packets.shift()!);
  }

  /** Grows the on-floor hash chain to n entries (shows the latest 18). */
  setJournal(kinds: string[]) {
    const show = kinds.slice(this.compact ? -11 : -18);
    while (this.chainBlocks.length > show.length) {
      this.chainGroup.remove(this.chainBlocks.shift()!);
      const l = this.chainLinks.shift();
      if (l) this.chainGroup.remove(l);
    }
    show.forEach((kind, i) => {
      let b = this.chainBlocks[i];
      if (!b) {
        b = new THREE.Mesh(new THREE.BoxGeometry(0.26, 0.26, 0.26), new THREE.MeshStandardMaterial({ roughness: 0.4, metalness: 0.2 }));
        b.userData.born = performance.now();
        this.chainGroup.add(b);
        this.chainBlocks.push(b);
        if (i > 0) {
          const link = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(-0.27, 0, 0), new THREE.Vector3(-0.15, 0, 0)]), new THREE.LineBasicMaterial({ color: this.pal.wire }));
          this.chainGroup.add(link);
          this.chainLinks.push(link);
        }
      }
      b.userData.kind = kind;
      b.position.set(i * 0.42, 0.14, 0);
      this.colorBlock(b);
      const link = this.chainLinks[i - 1];
      if (link) link.position.set(i * 0.42, 0.14, 0);
    });
    // keep the lane centred on the floor
    this.chainGroup.position.x = -((show.length - 1) * 0.42) / 2;
    if (this.chainLabel) this.chainLabel.position.set(this.chainGroup.position.x - 0.55, -2.92, -3.1);
  }

  private colorBlock(b: THREE.Mesh) {
    const k = String(b.userData.kind ?? "");
    const p = this.pal;
    const c = k === "Settled" ? 0x0ca30c : k === "Rejected" || k === "Cancelled" || k === "Expired" ? p.bad : k === "Paused" || k === "Unpaused" || k === "PolicyChanged" ? 0xfab219 : p.edge;
    (b.material as THREE.MeshStandardMaterial).color.set(c);
  }

  resize() {
    const w = this.host.clientWidth, h = this.host.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.css.setSize(w, h);
    this.camera.aspect = w / h;
    // keep the whole society in frame on narrow (mobile) screens
    const needHalfWidth = this.compact ? 6.4 : 9.2;
    const fov = THREE.MathUtils.degToRad(this.camera.fov);
    const dist = Math.max(15.5, needHalfWidth / (Math.tan(fov / 2) * this.camera.aspect));
    const dir = this.camera.position.clone().sub(this.controls.target).normalize();
    this.camera.position.copy(this.controls.target.clone().add(dir.multiplyScalar(dist)));
    this.camera.updateProjectionMatrix();
    // name cards are fixed-size HTML: thin them out when the agents sit close together on screen
    const halfWidthAtDist = Math.tan(fov / 2) * this.camera.aspect * dist;
    const pxPerAgent = (w / (2 * halfWidthAtDist)) * (this.compact ? 2.25 : 3.1);
    this.host.classList.toggle("tags-tight", pxPerAgent < 150);
    this.host.classList.toggle("tags-tiny", pxPerAgent < 100);
    // fog follows the camera distance, so narrow screens are not fogged out
    this.scene.fog = new THREE.Fog(this.pal.fog, dist * 0.95, dist * 2.2);
  }

  setVisible(v: boolean) {
    this.visible = v;
  }

  dispose() {
    this.disposed = true;
    cancelAnimationFrame(this.raf);
    this.controls.dispose();
    this.renderer.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      const mat = m.material as THREE.Material | THREE.Material[] | undefined;
      if (Array.isArray(mat)) mat.forEach((x) => x.dispose());
      else mat?.dispose?.();
    });
    this.renderer.domElement.remove();
    this.css.domElement.remove();
  }

  // ───────────────────────────── loop ─────────────────────────────

  private killPacket(p: Packet) {
    if (p.label) p.label.element.remove();
    this.scene.remove(p.mesh);
    p.mesh.geometry.dispose();
    (p.mesh.material as THREE.Material).dispose();
    (p.glow.material as THREE.Material).dispose();
  }

  private loop = () => {
    if (this.disposed) return;
    this.raf = requestAnimationFrame(this.loop);
    if (!this.visible || document.hidden) return;
    const dt = Math.min(this.clock.getDelta(), 0.05);
    const t = this.clock.elapsedTime;
    const now = performance.now();

    for (const a of this.agents.values()) {
      const bob = this.reduced ? 0 : Math.sin(t * 1.6 + a.base.x) * 0.05;
      a.group.position.y = a.base.y + bob;
      a.brain.rotation.y += dt * (0.5 + a.pulse * 4);
      a.brain.rotation.x = Math.sin(t * 0.7 + a.base.x) * 0.25;
      a.pulse = Math.max(0, a.pulse - dt * 1.1);
      const breathe = this.reduced ? 0.5 : 0.5 + 0.5 * Math.sin(t * 2.2 + a.base.x * 2);
      a.core.scale.setScalar(0.9 + breathe * 0.15 + a.pulse * 0.9);
      a.halo.scale.setScalar(1.0 + breathe * 0.2 + a.pulse * 1.8);
      const bad = a.core.userData.bad && a.pulse > 0.05;
      (a.core.material as THREE.MeshBasicMaterial).color.set(bad ? this.pal.bad : this.pal.agents[a.role]).offsetHSL(0, 0, this.pal.additive ? 0.15 + a.pulse * 0.25 : -0.05);
    }
    for (const m of this.mono.values()) {
      m.pulse = Math.max(0, m.pulse - dt * 1.2);
      (m.edges.material as THREE.LineBasicMaterial).opacity = 0.55 + m.pulse * 0.45;
      m.group.scale.setScalar(1 + m.pulse * 0.04);
    }
    this.vaultOrbit.rotation.y += dt * (this.reduced ? 0.1 : 0.4);

    // wires relax back to rest opacity
    for (const w of this.wires) {
      const mat = w.line.material as THREE.LineBasicMaterial;
      const rest = w.kind === "pay" ? 0.7 : 0.45;
      mat.opacity += (rest - mat.opacity) * Math.min(1, dt * 1.5);
      if (w.kind === "pay") (mat as unknown as THREE.LineDashedMaterial).dashSize = 0.12;
    }

    // packets
    for (let i = this.packets.length - 1; i >= 0; i--) {
      const p = this.packets[i];
      const k = Math.min(1, (now - p.t0) / p.dur);
      const e = k < 0.5 ? 4 * k * k * k : 1 - (-2 * k + 2) ** 3 / 2;
      p.mesh.position.copy(p.curve.getPointAt(e));
      const s = k > 0.85 ? (1 - k) / 0.15 : 1;
      p.mesh.scale.setScalar(Math.max(0.01, s));
      if (k >= 1) {
        this.killPacket(p);
        this.packets.splice(i, 1);
      }
    }

    // hash-chain blocks pop in
    for (const b of this.chainBlocks) {
      const age = (now - (b.userData.born ?? 0)) / 450;
      const s = age >= 1 ? 1 : 1 - (1 - age) ** 3;
      b.scale.setScalar(Math.max(0.01, s));
      b.rotation.y = age < 1 ? (1 - age) * Math.PI : 0;
    }

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
    this.css.render(this.scene, this.camera);
    this.declutter(); // every frame: ~10 small boxes, positions read from the renderer (no layout thrash)
  };

  private declutterTick = 0;
  /**
   * Name cards are HTML at fixed size; in perspective, on narrow screens or while the camera rotates,
   * neighbours can collide. Positions come straight from CSS2DRenderer's translate() (no layout reads
   * of animated margins), so the result is exact every frame; a nudged card glides via a CSS transition.
   *   1. agent + contract cards: kept, nudged one or two rows down if they would overlap
   *   2. decorative floor labels: fade out when crowded
   */
  private declutter() {
    type Box = { left: number; right: number; top: number; bottom: number };
    const base = (el: HTMLElement): Box | null => {
      const m = /translate\(([-\d.e]+)px,\s*([-\d.e]+)px\)/.exec(el.style.transform); // the px translate (the first one is in %)
      const w = el.offsetWidth, h = el.offsetHeight;
      if (!m || !w || el.style.display === "none") return null;
      const x = parseFloat(m[1]), y = parseFloat(m[2]);
      return { left: x - w / 2, right: x + w / 2, top: y - h / 2, bottom: y + h / 2 };
    };
    const placed: Box[] = [];
    const hits = (b: Box) => placed.some((p) => b.left < p.right + 4 && b.right > p.left - 4 && b.top < p.bottom + 3 && b.bottom > p.top - 3);
    const cards = [...this.host.querySelectorAll<HTMLElement>(".agent-tag, .mono-tag")]
      .map((el) => ({ el, b: base(el) }))
      .filter((c): c is { el: HTMLElement; b: Box } => !!c.b)
      .sort((a, b) => a.b.left - b.b.left);
    for (const { el, b } of cards) {
      const h = b.bottom - b.top;
      let dy = -1;
      for (const step of [0, 1, 2]) {
        const d = step * (h + 4);
        if (!hits({ ...b, top: b.top + d, bottom: b.bottom + d })) { dy = d; break; }
      }
      el.style.marginTop = dy > 0 ? `${Math.round(dy)}px` : "";
      el.style.opacity = dy < 0 ? "0" : "";
      if (dy >= 0) placed.push({ ...b, top: b.top + dy, bottom: b.bottom + dy });
    }
    for (const el of this.host.querySelectorAll<HTMLElement>(".lane-tag")) {
      const b = base(el);
      if (!b) continue;
      const crowded = hits(b);
      el.style.opacity = crowded ? "0" : "";
      if (!crowded) placed.push(b);
    }
  }
}

function fmtUsd(n: number) {
  const s = Math.abs(n).toFixed(2);
  return `${n < 0 ? "−" : n > 0 ? "+" : ""}$${s}`;
}
