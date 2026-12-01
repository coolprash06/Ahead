"use client";

// The 3D hero for Your Twin: the voxel student on a pedestal in a small stone
// room. Slow idle turn; drag to rotate (with a little inertia). No other motion.
// Loaded lazily (next/dynamic, ssr: false) from TwinStage so three.js only
// ships with this page.

import { useEffect, useMemo, useRef, type PointerEvent as ReactPointerEvent } from "react";
import { Canvas, useFrame, useThree } from "@react-three/fiber";
import { EffectComposer, ToneMapping, Vignette } from "@react-three/postprocessing";
import { ToneMappingMode } from "postprocessing";
import { BufferAttribute, BufferGeometry, Color, MeshStandardMaterial, PMREMGenerator, type Group, type PerspectiveCamera, type SpotLight } from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { PLINTH_PX, plinth, stageRoom, student, type VoxelSet } from "./studentModel";

const PX = 1 / 16;
const FOG = "#07080d";
const AUTO_SPEED = 0.3; // rad/s

const DIRS: { n: [number, number, number]; u: [number, number, number]; v: [number, number, number] }[] = [
  { n: [1, 0, 0], u: [0, 0, -1], v: [0, 1, 0] },
  { n: [-1, 0, 0], u: [0, 0, 1], v: [0, 1, 0] },
  { n: [0, 1, 0], u: [0, 0, 1], v: [1, 0, 0] },
  { n: [0, -1, 0], u: [1, 0, 0], v: [0, 0, 1] },
  { n: [0, 0, 1], u: [1, 0, 0], v: [0, 1, 0] },
  { n: [0, 0, -1], u: [-1, 0, 0], v: [0, 1, 0] },
];
const CORNERS: [number, number][] = [[-1, -1], [1, -1], [1, 1], [-1, -1], [1, 1], [-1, 1]];

/** Mesh a voxel set with hidden-face culling: vertex colours, one group per material slot. */
function toGeometry(set: VoxelSet): BufferGeometry {
  const lin = new Map<string, [number, number, number]>();
  const parts = [0, 1].map(() => ({ pos: [] as number[], nor: [] as number[], col: [] as number[] }));
  for (const vx of set.map.values()) {
    let c = lin.get(vx.c);
    if (!c) {
      const col = new Color(vx.c);
      c = [col.r, col.g, col.b];
      lin.set(vx.c, c);
    }
    const P = parts[vx.slot]!;
    for (const { n, u, v } of DIRS) {
      if (set.has(vx.x + n[0], vx.y + n[1], vx.z + n[2])) continue;
      for (const [a, b] of CORNERS) {
        P.pos.push(
          (vx.x + 0.5 + (n[0] + a * u[0] + b * v[0]) * 0.5) * PX,
          (vx.y + 0.5 + (n[1] + a * u[1] + b * v[1]) * 0.5) * PX,
          (vx.z + 0.5 + (n[2] + a * u[2] + b * v[2]) * 0.5) * PX,
        );
        P.nor.push(n[0], n[1], n[2]);
        P.col.push(c[0], c[1], c[2]);
      }
    }
  }
  const g = new BufferGeometry();
  const total = parts.reduce((s, p) => s + p.pos.length, 0);
  const pos = new Float32Array(total);
  const nor = new Float32Array(total);
  const col = new Float32Array(total);
  let o = 0;
  parts.forEach((p, slot) => {
    if (!p.pos.length) return;
    pos.set(p.pos, o);
    nor.set(p.nor, o);
    col.set(p.col, o);
    g.addGroup(o / 3, p.pos.length / 3, slot);
    o += p.pos.length;
  });
  g.setAttribute("position", new BufferAttribute(pos, 3));
  g.setAttribute("normal", new BufferAttribute(nor, 3));
  g.setAttribute("color", new BufferAttribute(col, 3));
  g.computeBoundingSphere();
  return g;
}

/** Turntable state, shared by the drag handlers and the frame loop (never React state). */
class Spin {
  yaw = -0.5;
  vel = 0;
  dragging = false;
  /** performance.now() of the last drag release: the idle turn resumes a moment later. */
  released = 0;
  /** Advance by dt seconds: drag inertia, then the idle turn eases back in. Returns the yaw. */
  step(dt: number) {
    if (!this.dragging) {
      this.yaw += this.vel * dt;
      this.vel *= Math.exp(-4 * dt);
      const since = (performance.now() - this.released) / 1000;
      this.yaw += AUTO_SPEED * dt * Math.min(1, Math.max(0, since - 1.2));
    }
    return this.yaw;
  }
}

export default function TwinScene() {
  const spin = useRef(new Spin());
  const drag = useRef({ x: 0, t: 0, id: -1 });

  const onDown = (e: ReactPointerEvent) => {
    if (e.button !== 0) return;
    drag.current = { x: e.clientX, t: performance.now(), id: e.pointerId };
    spin.current.dragging = true;
    spin.current.vel = 0;
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };
  const onMove = (e: ReactPointerEvent) => {
    if (!spin.current.dragging || e.pointerId !== drag.current.id) return;
    const now = performance.now();
    const d = (e.clientX - drag.current.x) * 0.009;
    spin.current.yaw += d;
    spin.current.vel = d / Math.max(0.008, (now - drag.current.t) / 1000);
    drag.current.x = e.clientX;
    drag.current.t = now;
  };
  const onUp = (e: ReactPointerEvent) => {
    if (e.pointerId !== drag.current.id) return;
    spin.current.dragging = false;
    spin.current.released = performance.now();
    if (performance.now() - drag.current.t > 80) spin.current.vel = 0;
  };

  return (
    <div
      className="absolute inset-0 cursor-grab touch-pan-y select-none active:cursor-grabbing"
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={onUp}
      aria-label="Your twin, a voxel student on a pedestal. Drag to rotate."
      role="img"
    >
      <Canvas
        dpr={[1, 1.5]}
        shadows="percentage"
        gl={{ antialias: false, powerPreference: "high-performance", stencil: false }}
        camera={{ fov: 30, near: 0.1, far: 40, position: [0, 1.5, 7] }}
      >
        <color attach="background" args={[FOG]} />
        <fogExp2 attach="fog" args={[FOG, 0.07]} />
        <Environment />
        <CameraFit />
        <Lights />
        <Room />
        <Turntable spin={spin} />
        <EffectComposer multisampling={4}>
          <ToneMapping mode={ToneMappingMode.ACES_FILMIC} />
          <Vignette offset={0.3} darkness={0.7} />
        </EffectComposer>
      </Canvas>
    </div>
  );
}

/** Soft procedural environment (no downloads) so the gold ring has something to reflect. */
function Environment() {
  const get = useThree((s) => s.get);
  useEffect(() => {
    const { gl, scene } = get();
    const pmrem = new PMREMGenerator(gl);
    const env = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    scene.environment = env;
    scene.environmentIntensity = 0.25;
    return () => {
      scene.environment = null;
      env.dispose();
      pmrem.dispose();
    };
  }, [get]);
  return null;
}

/** Keeps the whole student and pedestal in frame at any panel aspect ratio. */
function CameraFit() {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  const aspect = useThree((s) => s.size.width / s.size.height);
  useEffect(() => {
    const dist = 6.2 * Math.max(1, 0.95 / aspect);
    camera.position.set(0, 1.45, dist);
    camera.lookAt(0, 1.08, 0);
    camera.updateProjectionMatrix();
  }, [camera, aspect]);
  return null;
}

function Lights() {
  const key = useRef<SpotLight>(null);
  useEffect(() => {
    const k = key.current;
    if (!k) return;
    k.target.position.set(0, 1, 0);
    k.target.updateMatrixWorld();
  }, []);
  return (
    <>
      <hemisphereLight args={["#4a5680", "#120f14", 0.95]} />
      <spotLight
        ref={key}
        position={[1.7, 3.6, 3.4]}
        angle={0.5}
        penumbra={0.65}
        intensity={70}
        color="#ffe2bd"
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-bias={-0.0004}
        shadow-normalBias={0.02}
      />
      <pointLight position={[-2.6, 1.8, 2.4]} intensity={6} distance={9} color="#8aa2e0" />
      <pointLight position={[0, 2.4, -0.9]} intensity={3} distance={2.8} color="#e8b85a" />
      <pointLight position={[-2.2, 2.3, -1.6]} intensity={4} distance={5} color="#ffa04a" />
      <pointLight position={[2.2, 2.3, -1.6]} intensity={4} distance={5} color="#ffa04a" />
    </>
  );
}

function useMaterials() {
  return useMemo(() => {
    const matte = new MeshStandardMaterial({ vertexColors: true, roughness: 0.92, metalness: 0 });
    const metal = new MeshStandardMaterial({ vertexColors: true, roughness: 0.38, metalness: 0.8 });
    return [matte, metal];
  }, []);
}

function Room() {
  const mats = useMaterials();
  const geo = useMemo(() => toGeometry(stageRoom()), []);
  useEffect(
    () => () => {
      geo.dispose();
      mats.forEach((m) => m.dispose());
    },
    [geo, mats],
  );
  return <mesh geometry={geo} material={mats} receiveShadow />;
}

/** Pedestal and student turning together; drags add to the turn, the idle turn eases back in. */
function Turntable({ spin }: { spin: React.RefObject<Spin> }) {
  const group = useRef<Group>(null);
  const mats = useMaterials();
  const geo = useMemo(() => ({ plinth: toGeometry(plinth()), student: toGeometry(student()) }), []);
  useEffect(
    () => () => {
      geo.plinth.dispose();
      geo.student.dispose();
      mats.forEach((m) => m.dispose());
    },
    [geo, mats],
  );
  useFrame((_, delta) => {
    const yaw = spin.current.step(Math.min(delta, 0.05));
    if (group.current) group.current.rotation.y = yaw;
  });
  return (
    <group ref={group}>
      <mesh geometry={geo.plinth} material={mats} receiveShadow castShadow />
      <mesh geometry={geo.student} material={mats} position={[0, PLINTH_PX * PX, 0]} castShadow receiveShadow />
    </group>
  );
}
