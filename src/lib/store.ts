"use client";

// Browser-only state store: the whole AppState lives in localStorage.

import { useSyncExternalStore } from "react";
import { emptyTwin, type Twin } from "./twin";

export interface AppState {
  /** False until the student has saved or skipped their instructions on the first visit. */
  onboarded: boolean;
  /** The student model (twin.ts). */
  twin: Twin;
}

const PREFIX = "hah26-state-";
const KEY = `${PREFIX}v9`; // older versions are deleted on load; fields added within v9 are filled in (load())

let state: AppState | null = null;
const listeners = new Set<() => void>();

const fresh = (): AppState => ({ onboarded: false, twin: emptyTwin() });

function load(): AppState {
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(PREFIX) && k !== KEY) localStorage.removeItem(k);
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const saved = JSON.parse(raw) as AppState;
      // Fields added since it was saved (e.g. instructions) start empty.
      return { ...saved, twin: { ...emptyTwin(), ...saved.twin } };
    }
  } catch {
    // Corrupt or unavailable storage: start fresh.
  }
  return fresh();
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
  state = fn(get());
  persist();
  listeners.forEach((l) => l());
}

export function updateTwin(fn: (t: Twin) => Twin) {
  update((s) => ({ ...s, twin: fn(s.twin) }));
}

/** Current state outside React (for async handlers that must not use a stale render). */
export function getState(): AppState {
  return get();
}

/** Forget everything about the student and go back to onboarding. */
export function resetState() {
  update(fresh);
}

/** Current AppState, or null during server render / before hydration. */
export function useAppState(): AppState | null {
  return useSyncExternalStore(subscribe, get, () => null);
}
