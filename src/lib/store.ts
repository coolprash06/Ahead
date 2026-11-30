"use client";

// Browser-only state store. The whole AppState lives in localStorage:
// progress, grades and history never leave the student's device.

import { useSyncExternalStore } from "react";
import { localToday } from "./dates";
import { replan, syncToday } from "./planner";
import { buildSeed } from "./seed";
import { emptyTwin, normalizeTwin, refreshTwin } from "./twin";
import type { AppState } from "./types";

const KEY = "hah26-state-v5"; // bump to force a re-seed after seed changes

let state: AppState | null = null;
const listeners = new Set<() => void>();

function load(): AppState {
  const today = localToday();
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as AppState;
      // Untouched-by-time demo data is re-anchored to the real date, so a demo
      // seeded last night still tells the same story this morning.
      if (parsed.version === 1 && !(parsed.isDemo && parsed.createdOn !== today)) {
        // Days that passed since the last visit roll over as missed.
        parsed.twin = normalizeTwin(parsed.twin ?? emptyTwin(today));
        return parsed.isDemo ? parsed : refreshTwin(syncToday(parsed, today));
      }
    }
  } catch {
    // Corrupt or unavailable storage: fall through to a fresh seed.
  }
  return buildSeed(today);
}

function persist() {
  try {
    localStorage.setItem(KEY, JSON.stringify(state));
  } catch {
    // Storage full or blocked: keep working in memory.
  }
}

function get(): AppState {
  if (!state) {
    state = load();
    persist();
  }
  return state;
}

function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

/** Replace state with the result of `fn` and notify subscribers. */
export function update(fn: (s: AppState) => AppState) {
  // The twin's usage-learned behaviour follows every change to the task history.
  const prev = get();
  let next = refreshTwin(fn(prev));
  // The plan follows the twin and the exam predictor (tune.ts): a twin change or a new past paper replans.
  if (next.twin !== prev.twin || next.pastPapers !== prev.pastPapers) next = replan(next);
  state = next;
  persist();
  listeners.forEach((l) => l());
}

/** Current state outside React (for async handlers that must not use a stale render). */
export function getState(): AppState {
  return get();
}

/** Throw away everything and re-seed the demo student. */
export function resetDemo() {
  update(() => buildSeed(localToday()));
}

/** Current AppState, or null during server render / before hydration. */
export function useAppState(): AppState | null {
  return useSyncExternalStore(subscribe, get, () => null);
}
