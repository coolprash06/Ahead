// Changing the material (upload, delete, tag) writes to this machine's disk, so it only works locally.

export const uploadsEnabled = () => process.env.NODE_ENV === "development" || process.env.ENABLE_UPLOADS === "1";

/** The error response for a request that may not change the material, else null. */
export function refuseChange(request: Request): Response | null {
  if (!uploadsEnabled()) return Response.json({ error: "Resources can only be changed when Ahead runs locally." }, { status: 403 });
  // Another site open in the same browser must not be able to post to localhost.
  const origin = request.headers.get("origin");
  if (origin && (!URL.canParse(origin) || new URL(origin).host !== request.headers.get("host"))) return Response.json({ error: "Cross-site request refused." }, { status: 403 });
  return null;
}
