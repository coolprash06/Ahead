// Shape of GET /api/material/[key] (shared by the route and the preview dialog).

export interface PreviewBlock {
  /** figure: `text` is the image file name. */
  kind: "text" | "markdown" | "figure";
  text: string;
  /** Small heading above the block (page, section). */
  label?: string | null;
}

export type MaterialPreview =
  /** Original PDF, shown in the browser's viewer. */
  | { mode: "pdf"; url: string }
  /** Original transcript or note, as text. */
  | { mode: "original"; blocks: PreviewBlock[] }
  /** Original file missing: rebuilt from the search index. */
  | { mode: "indexed"; blocks: PreviewBlock[] }
  | { mode: "unavailable"; reason: string };
