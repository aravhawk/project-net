/** A tiny stand-in for a member's app, loaded in the lab's preview frames through srcDoc (no network, no real app). */
export function previewDoc(version: 1 | 2 = 2): string {
  const note = version === 2 ? "<p class=\"note\">Leave this tab for more than three seconds and it will have something to say.</p>" : "";
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Roast timer</title><style>
*{box-sizing:border-box}body{margin:0;background:#f6f5f0;color:#1b1f2a;font-family:system-ui,sans-serif}
main{display:grid;justify-items:center;gap:18px;padding:12vh 20px 0;text-align:center}
.clock{font-size:64px;font-variant-numeric:tabular-nums;margin:0;letter-spacing:-0.02em}
button{background:#2848c7;color:#fff;border:0;border-radius:10px;padding:12px 20px;font-size:16px}
.note{max-width:20rem;margin:0;color:#4a5160;font-size:14px;line-height:1.5}
</style></head><body><main><p class="clock">25:00</p><button>Start studying</button>${note}</main></body></html>`;
}
