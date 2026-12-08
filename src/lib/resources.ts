// Client side of /api/resources: shapes shared with the route, and the calls that change the list.

import type { ChapterId } from "./course";
import type { PaperType, ResourceManifest } from "./rag/courses";

export interface Resources extends ResourceManifest {
  /** This server may upload, delete and tag (it runs locally). */
  editable: boolean;
}

/** Types the upload form offers. */
export const UPLOAD_KINDS = ["transcript", "slides", "notes", "course-paper", "textbook", "other-paper"] as const;
export type UploadKind = (typeof UPLOAD_KINDS)[number];
export const MAX_UPLOAD_MB = 100;

async function call(init?: RequestInit): Promise<Resources> {
  const res = await fetch("/api/resources", { ...init, headers: { "content-type": "application/json" } });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error ?? `Request failed (${res.status}).`);
  return body as Resources;
}

export const fetchResources = (signal: AbortSignal) => call({ signal });
export const saveTags = (tags: Record<string, ChapterId[]>) => call({ method: "PATCH", body: JSON.stringify({ tags }) });
export const savePaperType = (key: string, type: PaperType) => call({ method: "PATCH", body: JSON.stringify({ papers: { [key]: type } }) });
export const deleteResource = (key: string) => call({ method: "DELETE", body: JSON.stringify({ key }) });
