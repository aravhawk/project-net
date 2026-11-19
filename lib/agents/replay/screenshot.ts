import sharp from "sharp";

/**
 * A stand-in for the Playwright screenshot of the study timer, drawn from the same colors the app uses. The fake sandbox
 * writes it where the recording's screenshot event points, so the run page has a real image to show. A live run takes
 * a real screenshot of the real preview instead.
 */
export async function renderStudyTimerScreenshot(accent: string, dark = false): Promise<Buffer> {
  const paper = dark ? "#16150f" : "#f6f3ec";
  const ink = dark ? "#f1eee6" : "#1d1b17";
  const ink2 = dark ? "#a09a8c" : "#6b665c";
  const line = dark ? "#34312a" : "#ddd7c8";
  const circumference = 2 * Math.PI * 150;
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="1280" height="800" viewBox="0 0 1280 800">
  <rect width="1280" height="800" fill="${paper}"/>
  <text x="640" y="150" text-anchor="middle" font-family="serif" font-size="44" font-weight="600" fill="${ink}">Study timer</text>
  <text x="640" y="196" text-anchor="middle" font-family="sans-serif" font-size="20" fill="${ink2}">Leave this tab or tap the phone button and the timer will have opinions.</text>
  <circle cx="640" cy="440" r="150" fill="none" stroke="${line}" stroke-width="22"/>
  <circle cx="640" cy="440" r="150" fill="none" stroke="${accent}" stroke-width="22" stroke-dasharray="${circumference * 0.18} ${circumference}" transform="rotate(-90 640 440)"/>
  <text x="640" y="462" text-anchor="middle" font-family="sans-serif" font-size="68" font-weight="600" fill="${ink}">20:31</text>
  <text x="640" y="500" text-anchor="middle" font-family="sans-serif" font-size="20" fill="${ink2}">Focus</text>
  <rect x="548" y="640" width="184" height="52" rx="10" fill="${accent}"/>
  <text x="640" y="673" text-anchor="middle" font-family="sans-serif" font-size="20" fill="${paper}">Pause</text>
</svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}
