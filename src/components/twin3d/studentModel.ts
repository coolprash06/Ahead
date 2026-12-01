// Voxel student (original design: hoodie, backpack, a book) and the stage it
// stands on. Plain data, no three.js import, so the static fallback can draw
// the front view without pulling in the 3D bundle.
// 1 px = 1/16 m. Model faces +Z; the character's right is -X. Feet on y = 0.

export const SLOT = { matte: 0, metal: 1 } as const;
export type Slot = (typeof SLOT)[keyof typeof SLOT];

export interface Vox {
  x: number;
  y: number;
  z: number;
  c: string;
  slot: Slot;
}

/** Stable 0..1 hash of an integer cell coordinate. */
export function hash3(x: number, y: number, z: number, seed = 0) {
  let h = (x * 374761393 + y * 668265263 + z * 2147483647 + seed * 144665) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

const k = (x: number, y: number, z: number) => ((x + 512) * 1024 + (y + 512)) * 1024 + (z + 512);

export class VoxelSet {
  map = new Map<number, Vox>();
  set(x: number, y: number, z: number, c: string, slot: Slot = SLOT.matte) {
    this.map.set(k(x, y, z), { x, y, z, c, slot });
    return this;
  }
  has(x: number, y: number, z: number) {
    return this.map.has(k(x, y, z));
  }
  box(x0: number, y0: number, z0: number, x1: number, y1: number, z1: number, c: string | ((x: number, y: number, z: number) => string | null), slot: Slot = SLOT.matte) {
    for (let x = x0; x < x1; x++)
      for (let y = y0; y < y1; y++)
        for (let z = z0; z < z1; z++) {
          const col = typeof c === "function" ? c(x, y, z) : c;
          if (col !== null) this.set(x, y, z, col, slot);
        }
    return this;
  }
}

/** Fabric variation: an occasional slightly darker or lighter pixel. */
function vary(a: string, b: string, x: number, y: number, z: number, seed: number) {
  return hash3(x, y, z, seed) < 0.16 ? b : a;
}

const SKIN = "#d39a72";
const SKIN_D = "#bb825c";
const HAIR = "#2e1f16";
const HAIR_L = "#3d2a1d";
const HOODIE = "#1f7a72";
const HOODIE_D = "#18625b";
const HOODIE_DD = "#124b46";
const JEANS = "#34507e";
const JEANS_D = "#2b4369";
const SHOE = "#eceae4";
const SOLE = "#3a3a40";
const PACK = "#d39b2e";
const PACK_D = "#b07d1f";
const STRAP = "#5a3d1e";
const BOOK = "#a8322d";
const BOOK_D = "#86251f";
const PAGES = "#f1e6c8";
const GOLD = "#e0b13e";

export function student(): VoxelSet {
  const v = new VoxelSet();

  // legs: sneakers, jeans with a lighter turn-up
  for (const [x0, x1] of [[-4, 0], [0, 4]] as const) {
    v.box(x0, 0, -2, x1, 1, 3, SOLE);
    v.box(x0, 1, -2, x1, 2, 3, (x, y, z) => (z === 2 ? SHOE : vary(SHOE, "#d8d5cc", x, y, z, 1)));
    v.box(x0, 2, -2, x1, 3, 2, "#4a6898");
    v.box(x0, 3, -2, x1, 12, 2, (x, y, z) => vary(JEANS, JEANS_D, x, y, z, 2));
  }
  // laces
  v.set(-2, 1, 2, "#9aa0aa").set(1, 1, 2, "#9aa0aa");

  // torso: hoodie with a darker hem band, kangaroo pocket and drawstrings
  v.box(-4, 12, -2, 4, 24, 2, (x, y, z) => {
    if (y === 12) return HOODIE_DD;
    if (z === 1 && y >= 14 && y <= 17 && x >= -3 && x <= 2) return y === 17 || x === -3 || x === 2 ? HOODIE_DD : HOODIE_D;
    if (z === 1 && (x === -1 || x === 0) && y >= (x === -1 ? 19 : 20) && y <= 22) return "#e9e4d8";
    return vary(HOODIE, HOODIE_D, x, y, z, 3);
  });
  // hood bunched on the upper back, and the collar round the neck
  v.box(-4, 23, -4, 4, 24, -2, HOODIE_D);
  v.box(-4, 23, -5, 4, 29, -4, (x, y, z) => (y === 28 || x === -4 || x === 3 ? HOODIE_D : vary(HOODIE, HOODIE_DD, x, y, z, 4)));
  for (let z = -4; z < 4; z++) v.set(-5, 24, z, HOODIE_D).set(4, 24, z, HOODIE_D);

  // arms: sleeves with ribbed cuffs, hands below
  for (const [x0, x1] of [[-7, -4], [4, 7]] as const) {
    v.box(x0, 11, -2, x1, 13, 2, (x, y, z) => vary(SKIN, SKIN_D, x, y, z, 5));
    v.box(x0, 13, -2, x1, 14, 2, HOODIE_DD);
    v.box(x0, 14, -2, x1, 24, 2, (x, y, z) => vary(HOODIE, HOODIE_D, x, y, z, 6));
  }

  // backpack on the back: body, front pocket, top handle; straps over the chest
  v.box(-4, 13, -6, 4, 23, -2, (x, y, z) => {
    if (y === 22 || y === 13) return PACK_D;
    if (z === -6 && y === 19) return "#8d8a80"; // zip
    return vary(PACK, PACK_D, x, y, z, 7);
  });
  v.box(-3, 14, -7, 3, 18, -6, (x, y) => (y === 17 ? "#8d8a80" : PACK_D));
  v.box(-1, 23, -5, 1, 24, -4, STRAP);
  for (const x of [-3, 2]) {
    v.box(x, 15, 2, x + 1, 24, 3, STRAP);
    v.set(x, 18, 2, "#9aa0aa", SLOT.metal); // buckle
  }

  // a book in the left hand: red covers, cream pages, a gold title band
  v.box(7, 9, -3, 10, 17, 3, (x, y, z) => {
    if (x === 8 && z > -3 && y > 9 && y < 16) return PAGES;
    if (x === 9 && (y === 13 || y === 14) && z >= -1 && z <= 1) return GOLD;
    return z === -3 ? BOOK_D : vary(BOOK, BOOK_D, x, y, z, 8);
  });

  // head: 8³, short hair with a fringe, simple face
  v.box(-4, 24, -4, 4, 32, 4, (x, y, z) => {
    const hairTop = y >= 30;
    const hairBack = z <= -3 && y >= 26;
    const hairSide = (x === -4 || x === 3) && y >= 28 && z <= 1;
    const fringe = z === 3 && y === 29 && (x === -4 || x === -3 || x === 1 || x === 2 || x === 3);
    if (hairTop || hairBack || hairSide || fringe) return vary(HAIR, HAIR_L, x, y, z, 9);
    if (z === 3) {
      if (y === 28 && (x === -3 || x === -2 || x === 1 || x === 2)) return HAIR; // brows
      if (y === 27) {
        if (x === -3 || x === 2) return "#f4f1ea";
        if (x === -2 || x === 1) return "#2b2f3c";
      }
      if (y === 26 && (x === -1 || x === 0)) return SKIN_D;
      if (y === 25 && x >= -1 && x <= 0) return "#9a5546";
    }
    return vary(SKIN, SKIN_D, x, y, z, 10);
  });
  return v;
}

export const STUDENT_H = 32;

/** Front orthographic view (nearest voxel per x, y), for the static fallback. */
export function frontView(v: VoxelSet) {
  const best = new Map<string, Vox>();
  for (const vx of v.map.values()) {
    const key = `${vx.x},${vx.y}`;
    const cur = best.get(key);
    if (!cur || vx.z > cur.z) best.set(key, vx);
  }
  return [...best.values()];
}

// ---------------- stage ----------------

const BRICK = ["#2c2f3a", "#343846", "#3c404e", "#464b5a"];
const MORTAR = "#14151b";
const GOLDS = ["#e0b13e", "#c9952c", "#f0c95a"];
const FELT = ["#1d2a4a", "#1a2643", "#213052"];
const pick = (cols: string[], x: number, y: number, z: number, seed: number) => cols[Math.floor(hash3(x, y, z, seed) * cols.length)]!;

/** Brick colour on a face whose in-plane coordinates are (u along the course, v across). */
function brick(u: number, w: number, seed: number) {
  const row = Math.floor(w / 4);
  const off = row % 2 === 0 ? 0 : 4;
  const bu = (((u + off) % 8) + 8) % 8;
  if (((w % 4) + 4) % 4 === 3 || bu === 7) return MORTAR;
  const id = Math.floor((u + off) / 8) * 7 + row * 13;
  const base = BRICK[Math.floor(hash3(id, row, 0, seed) * BRICK.length)]!;
  return hash3(u, w, seed, 3) < 0.12 ? "#262833" : base;
}

/** Stone floor and back wall. */
export function stageRoom(): VoxelSet {
  const v = new VoxelSet();
  for (let x = -40; x < 40; x++) for (let z = -32; z < 40; z++) v.set(x, -1, z, brick(x, z, 1));
  for (let x = -40; x < 40; x++) for (let y = 0; y < 60; y++) v.set(x, y, -33, brick(x, y, 2));
  for (let x = -40; x < 40; x++) v.set(x, 0, -32, "#22242d").set(x, 1, -32, "#2a2d37");
  return v;
}

/** Round pedestal (radius 12 px, 4 px high): stone sides, navy felt top, gold ring. */
export const PLINTH_PX = 4;
export function plinth(): VoxelSet {
  const v = new VoxelSet();
  for (let x = -13; x < 13; x++)
    for (let z = -13; z < 13; z++) {
      const r = Math.hypot(x + 0.5, z + 0.5);
      if (r > 12.6) continue;
      for (let y = 0; y < 4; y++) {
        if (y < 3) {
          const a = Math.atan2(z + 0.5, x + 0.5);
          v.set(x, y, z, y === 0 ? "#22242d" : brick(Math.round(a * 12), y + 1, 6));
        } else if (r > 11.2) v.set(x, y, z, pick(GOLDS, x, y, z, 7), SLOT.metal);
        else if (r > 10) v.set(x, y, z, "#141c33");
        else v.set(x, y, z, pick(FELT, x, y, z, 8));
      }
    }
  return v;
}
