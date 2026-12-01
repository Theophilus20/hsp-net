/**
 * HSP-Net mark — "Quorum Seal".
 * A hexagonal seal ring (HashKey Chain) holds a sealed commitment cube; four voxel agents orbit
 * it, each wired to the core. No single agent can open the seal — only the quorum moves value.
 */
import * as THREE from "three";

const AGENTS_DARK = [0x3987e5, 0xd95926, 0x199e70, 0xc98500];
const AGENTS_LIGHT = [0x2a78d6, 0xeb6834, 0x1baf7a, 0xeda100];

export class LogoMark {
  private renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera = new THREE.PerspectiveCamera(30, 1, 0.1, 50);
  private root = new THREE.Group();
  private orbit = new THREE.Group();
  private core: THREE.Mesh;
  private coreEdges: THREE.LineSegments;
  private ring: THREE.Mesh;
  private agents: THREE.Mesh[] = [];
  private wires: THREE.Line[] = [];
  private raf = 0;
  private t0 = performance.now();
  private hover = 0;

  constructor(private canvas: HTMLCanvasElement, private size: number, theme: "dark" | "light", private animate: boolean) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, alpha: true });
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio * (size < 64 ? 1.5 : 1), 3));
    this.renderer.setSize(size, size, false);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.camera.position.set(0, 0.6, 7.2);
    this.camera.lookAt(0, 0, 0);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x333333, 2.2));
    const key = new THREE.DirectionalLight(0xffffff, 2);
    key.position.set(3, 5, 4);
    this.scene.add(key);

    // hexagonal seal ring: a torus with 6 tubular segments
    this.ring = new THREE.Mesh(new THREE.TorusGeometry(1.75, 0.13, 10, 6), new THREE.MeshStandardMaterial({ roughness: 0.35, metalness: 0.5 }));
    this.ring.rotation.z = Math.PI / 6;
    // sealed commitment core
    this.core = new THREE.Mesh(new THREE.BoxGeometry(0.95, 0.95, 0.95), new THREE.MeshStandardMaterial({ roughness: 0.3, metalness: 0.35 }));
    this.coreEdges = new THREE.LineSegments(new THREE.EdgesGeometry(this.core.geometry), new THREE.LineBasicMaterial());
    this.core.add(this.coreEdges);
    this.core.rotation.set(0.6, 0.7, 0);
    // four voxel agents on a tilted orbit, wired to the core
    for (let i = 0; i < 4; i++) {
      const a = new THREE.Mesh(new THREE.BoxGeometry(0.42, 0.42, 0.42), new THREE.MeshStandardMaterial({ roughness: 0.45 }));
      const ang = (i / 4) * Math.PI * 2 + Math.PI / 4;
      a.position.set(Math.cos(ang) * 1.18, Math.sin(ang) * 1.18, 0);
      this.orbit.add(a);
      this.agents.push(a);
      const w = new THREE.Line(new THREE.BufferGeometry().setFromPoints([new THREE.Vector3(), a.position.clone()]), new THREE.LineBasicMaterial({ transparent: true, opacity: 0.7 }));
      this.orbit.add(w);
      this.wires.push(w);
    }
    this.root.add(this.ring, this.core, this.orbit);
    this.root.rotation.x = -0.18;
    this.scene.add(this.root);
    this.setTheme(theme);
    this.frame();
  }

  setTheme(theme: "dark" | "light") {
    const ink = theme === "dark" ? 0xf0efec : 0x1a1a17;
    const paper = theme === "dark" ? 0x16160f : 0xfbfaf6;
    (this.ring.material as THREE.MeshStandardMaterial).color.set(ink);
    (this.core.material as THREE.MeshStandardMaterial).color.set(paper);
    (this.coreEdges.material as THREE.LineBasicMaterial).color.set(ink);
    const cols = theme === "dark" ? AGENTS_DARK : AGENTS_LIGHT;
    this.agents.forEach((a, i) => (a.material as THREE.MeshStandardMaterial).color.set(cols[i]));
    this.wires.forEach((w, i) => (w.material as THREE.LineBasicMaterial).color.set(cols[i]));
    if (!this.animate) this.render();
  }

  setHover(h: boolean) {
    this.hover = h ? 1 : 0;
  }

  private render() {
    this.renderer.render(this.scene, this.camera);
  }

  private frame = () => {
    const t = (performance.now() - this.t0) / 1000;
    if (this.animate) {
      const speed = 1 + this.hover * 2.5;
      this.orbit.rotation.z = -t * 0.35 * speed;
      this.agents.forEach((a, i) => (a.rotation.x = a.rotation.y = t * 0.8 + i));
      this.core.rotation.y = 0.7 + t * 0.45;
      this.core.rotation.x = 0.6 + Math.sin(t * 0.6) * 0.15;
      this.root.rotation.y = Math.sin(t * 0.4) * 0.35;
      this.raf = requestAnimationFrame(this.frame);
    }
    this.render();
  };

  dispose() {
    cancelAnimationFrame(this.raf);
    this.renderer.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      m.geometry?.dispose?.();
      (m.material as THREE.Material | undefined)?.dispose?.();
    });
  }
}
