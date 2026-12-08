"use client";

// Voxel avatar: hero stage on Your Twin, small portrait on the home profile card. Lazy-loads the three.js scene only when WebGL is
// available; otherwise (and while the scene loads) shows a static front view
// of the same voxel student.

import dynamic from "next/dynamic";
import { useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { frontView, STUDENT_H, student } from "./studentModel";

const TwinScene = dynamic(() => import("./TwinScene"), { ssr: false, loading: () => null });

let webgl: boolean | undefined;
function hasWebGL(): boolean {
  if (webgl === undefined) {
    try {
      const c = document.createElement("canvas");
      webgl = !!(c.getContext("webgl2") || c.getContext("webgl"));
    } catch {
      webgl = false;
    }
  }
  return webgl;
}
const noSubscribe = () => () => {};

/** compact: small portrait for inside a link (turns by itself, ignores the pointer, no captions). */
export function TwinStage({ compact = false }: { compact?: boolean }) {
  // null on the server; the browser answers after hydration.
  const gl = useSyncExternalStore<boolean | null>(noSubscribe, hasWebGL, () => null);
  // Next keeps visited pages mounted but hidden, and hiding disposes the canvas's WebGL context.
  // A new key gives the scene a fresh canvas when the page is shown again.
  const [run, setRun] = useState(0);
  useEffect(() => () => setRun((r) => r + 1), []);
  return (
    <div className={`relative overflow-hidden border-[3px] border-black bg-[#07080d] ${compact ? "pointer-events-none h-28 w-24 shrink-0" : "h-[320px] shadow-[4px_4px_0_#000] sm:h-[380px]"}`}>
      <StaticStudent dim={gl === true} />
      {gl && <TwinScene key={run} />}
      {!compact && (
        <p className="pointer-events-none absolute inset-x-0 bottom-2 text-center text-[11px] text-zinc-400">
          {gl === false ? "3D view needs WebGL: showing a still image" : "Drag to rotate"}
        </p>
      )}
    </div>
  );
}

/** Front view of the voxel model as SVG pixels, on a flat pedestal. */
function StaticStudent({ dim }: { dim: boolean }) {
  const px = useMemo(() => frontView(student()), []);
  const minX = -8;
  const W = 18;
  return (
    <div className={`absolute inset-0 grid place-items-center bg-[radial-gradient(ellipse_at_center,#1a1d27_0%,#07080d_70%)]`} aria-hidden={dim}>
      <svg viewBox={`${minX - 6} -2 ${W + 12} ${STUDENT_H + 6}`} className="h-[78%]" shapeRendering="crispEdges" role="img" aria-label="Your twin, a voxel student">
        <rect x={minX - 5} y={STUDENT_H} width={W + 10} height={1} fill="#e0b13e" />
        <rect x={minX - 5} y={STUDENT_H + 1} width={W + 10} height={2.5} fill="#343846" />
        {px.map((p) => (
          <rect key={`${p.x},${p.y}`} x={p.x} y={STUDENT_H - 1 - p.y} width={1} height={1} fill={p.c} />
        ))}
      </svg>
    </div>
  );
}
