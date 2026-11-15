/**
 * Shared trigger for the scheduled functions in netlify/functions. The jobs themselves are the Next.js route handlers
 * under app/api/cron/*, which keep their CRON_SECRET bearer check; a scheduled function just calls one over HTTPS.
 *
 * - URL is the site's main address, which Netlify provides to functions at runtime (the custom domain once it is set).
 * - CRON_SECRET must be set in the Netlify UI with the Functions scope (variables in netlify.toml never reach
 *   functions).
 * - Scheduled functions stop after 30 seconds. The route keeps running in its own function, so a slow run is logged
 *   here as a timeout but still finishes there.
 */
export async function triggerCron(path: "/api/cron/maintenance" | "/api/cron/digest"): Promise<void> {
  const base = (process.env.URL || process.env.NEXT_PUBLIC_APP_URL || "").replace(/\/$/, "");
  const secret = process.env.CRON_SECRET;
  if (!base || !secret) {
    console.error(`[cron] ${path} skipped: ${base ? "CRON_SECRET" : "URL"} is not set for functions.`);
    return;
  }
  const started = Date.now();
  try {
    const res = await fetch(`${base}${path}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${secret}` },
      signal: AbortSignal.timeout(28_000),
    });
    const body = (await res.text()).slice(0, 500);
    if (!res.ok) console.error(`[cron] ${path} answered ${res.status} after ${Date.now() - started} ms: ${body}`);
    else console.info(`[cron] ${path} ok in ${Date.now() - started} ms: ${body}`);
  } catch (err) {
    console.error(`[cron] ${path} failed after ${Date.now() - started} ms:`, err instanceof Error ? err.message : err);
  }
}
