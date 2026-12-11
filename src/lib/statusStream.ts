// Client side of llm.ts statusStream(): POST, surface each status line as it
// arrives, resolve with the final result or throw the route's error message.

export async function postWithStatus<T = Record<string, unknown>>(
  url: string,
  init: RequestInit,
  onStatus: (message: string) => void,
  /** Any other line type the route sends (agent trace events). */
  onEvent?: (event: { type: string; [key: string]: unknown }) => void,
): Promise<T> {
  const res = await fetch(url, { method: "POST", ...init });
  if (!res.ok || !res.body || !res.headers.get("content-type")?.includes("ndjson")) {
    // Validation errors are returned as plain JSON before any LLM work starts.
    const body = await res.json().catch(() => ({}));
    throw new Error(body.error ?? `Request failed (${res.status}).`);
  }
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  for (;;) {
    const { done, value } = await reader.read();
    buf += dec.decode(value, { stream: !done });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (!line) continue;
      const msg = JSON.parse(line);
      if (msg.type === "status") onStatus(msg.message);
      else if (msg.type === "error") throw new Error(msg.error ?? "Request failed.");
      else if (msg.type === "result") return msg as T;
      else onEvent?.(msg);
    }
    if (done) throw new Error("The server closed the connection early.");
  }
}
