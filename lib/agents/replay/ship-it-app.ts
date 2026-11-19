/**
 * The app the recorded Ship It run builds: a study timer that roasts you when you check your phone. Plain HTML, CSS and
 * JavaScript, system fonts only, no network requests, under 8 KB in total. These are real files; the fake sandbox
 * writes them to disk when the replay reaches the build step, so the dev preview shows a working app.
 */

export const STUDY_TIMER_HTML = String.raw`<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Study timer</title>
  <link rel="stylesheet" href="style.css">
</head>
<body>
  <main>
    <h1>Study timer</h1>
    <p class="intro">Leave this tab or tap the phone button and the timer will have opinions.</p>
    <div class="presets" role="group" aria-label="Session length">
      <button type="button" data-minutes="15">15 min</button>
      <button type="button" data-minutes="25" aria-pressed="true">25 min</button>
      <button type="button" data-minutes="45">45 min</button>
    </div>
    <div class="ring" id="ring">
      <div class="face">
        <div class="time" id="time" role="timer">25:00</div>
        <div class="state" id="state">Ready</div>
      </div>
    </div>
    <div class="controls">
      <button type="button" class="primary" id="start">Start</button>
      <button type="button" id="reset">Reset</button>
    </div>
    <button type="button" class="phone" id="phone">I picked up my phone</button>
    <section class="roast" aria-live="polite">
      <p id="roast-text">Nothing to roast yet.</p>
      <p class="count" id="count">Phone checks this session: 0</p>
    </section>
  </main>
  <script src="script.js"></script>
</body>
</html>
`;

export const STUDY_TIMER_CSS = String.raw`:root {
  --paper: #f6f3ec;
  --ink: #1d1b17;
  --ink-2: #6b665c;
  --line: #ddd7c8;
  --accent: #2f5bd8;
  --wash: #e9eefc;
}

@media (prefers-color-scheme: dark) {
  :root {
    --paper: #16150f;
    --ink: #f1eee6;
    --ink-2: #a09a8c;
    --line: #34312a;
    --accent: #7d9bff;
    --wash: #1f2540;
  }
}

* { box-sizing: border-box; }

body {
  margin: 0;
  min-height: 100vh;
  display: grid;
  place-items: center;
  background: var(--paper);
  color: var(--ink);
  font-family: ui-sans-serif, system-ui, -apple-system, "Segoe UI", sans-serif;
}

main {
  width: min(92vw, 26rem);
  padding: 2rem 0;
  text-align: center;
}

h1 {
  margin: 0 0 0.5rem;
  font-family: ui-serif, Georgia, serif;
  font-size: 2rem;
  font-weight: 600;
}

.intro { margin: 0 0 1.5rem; color: var(--ink-2); }

.presets, .controls { display: flex; justify-content: center; gap: 0.5rem; }

button {
  min-height: 2.5rem;
  padding: 0 1rem;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: transparent;
  color: var(--ink);
  font: inherit;
  cursor: pointer;
  transition: transform 160ms ease-out, border-color 160ms ease-out;
}

button:hover { border-color: var(--ink-2); }
button:active { transform: scale(0.98); }
button:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px; }
button[aria-pressed="true"] { background: var(--wash); border-color: var(--accent); color: var(--accent); }
button.primary { background: var(--accent); border-color: var(--accent); color: var(--paper); min-width: 6rem; }

.ring {
  --done: 0;
  width: 15rem;
  height: 15rem;
  margin: 1.75rem auto;
  border-radius: 50%;
  display: grid;
  place-items: center;
  background: conic-gradient(var(--accent) calc(var(--done) * 360deg), var(--line) 0);
}

.face {
  width: 13.5rem;
  height: 13.5rem;
  border-radius: 50%;
  display: grid;
  place-content: center;
  background: var(--paper);
}

.time { font-size: 3.5rem; font-variant-numeric: tabular-nums; font-weight: 600; }
.state { color: var(--ink-2); font-size: 0.9rem; }

.phone { margin-top: 1rem; width: 100%; }

.roast { margin-top: 1.5rem; padding-top: 1rem; border-top: 1px solid var(--line); }
.roast p { margin: 0 0 0.5rem; }
.count { color: var(--ink-2); font-size: 0.85rem; font-variant-numeric: tabular-nums; }

@media (prefers-reduced-motion: reduce) {
  button { transition: none; }
}
`;

export const STUDY_TIMER_JS = String.raw`(function () {
  "use strict";

  var ROASTS = [
    "Your phone is not studying. You were supposed to be the one doing that.",
    "Nothing on that screen is more important than the thing you already paid for.",
    "The notification you were hoping for is not coming. It never does.",
    "Your future self just sighed at you. Loudly.",
    "That is the third check and still no news from the group chat.",
    "The scroll will be there in twenty minutes. Your grade will not wait.",
    "Fascinating. A person who needs a timer and also a second screen.",
    "You opened the phone to check the time. The timer is right here.",
    "Somewhere a textbook is waiting and judging you quietly.",
    "Plot twist: the feed has not changed since the last time you looked.",
    "Focus was going so well. It was nice while it lasted.",
    "Put it face down. Better, put it in another room."
  ];

  var el = function (id) { return document.getElementById(id); };
  var minutes = 25;
  var remaining = minutes * 60;
  var timer = null;
  var checks = 0;
  var lastRoast = -1;
  var leftAt = 0;

  function pad(n) { return n < 10 ? "0" + n : String(n); }

  function render() {
    var text = pad(Math.floor(remaining / 60)) + ":" + pad(remaining % 60);
    el("time").textContent = text;
    el("ring").style.setProperty("--done", String(1 - remaining / (minutes * 60)));
    document.title = text + " Study timer";
  }

  function roast(prefix) {
    var i;
    do { i = Math.floor(Math.random() * ROASTS.length); } while (i === lastRoast);
    lastRoast = i;
    checks += 1;
    el("roast-text").textContent = (prefix ? prefix + " " : "") + ROASTS[i];
    el("count").textContent = "Phone checks this session: " + checks;
  }

  function stop(label) {
    clearInterval(timer);
    timer = null;
    el("start").textContent = "Start";
    el("state").textContent = label;
  }

  function tick() {
    remaining -= 1;
    render();
    if (remaining <= 0) stop("Done. Put the phone down for five minutes.");
  }

  function start() {
    if (timer) return stop("Paused");
    if (remaining <= 0) remaining = minutes * 60;
    timer = setInterval(tick, 1000);
    el("start").textContent = "Pause";
    el("state").textContent = "Focus";
  }

  function reset() {
    stop("Ready");
    remaining = minutes * 60;
    checks = 0;
    el("roast-text").textContent = "Nothing to roast yet.";
    el("count").textContent = "Phone checks this session: 0";
    render();
  }

  document.querySelectorAll("[data-minutes]").forEach(function (button) {
    button.addEventListener("click", function () {
      minutes = Number(button.dataset.minutes);
      document.querySelectorAll("[data-minutes]").forEach(function (other) {
        other.setAttribute("aria-pressed", String(other === button));
      });
      reset();
    });
  });

  el("start").addEventListener("click", start);
  el("reset").addEventListener("click", reset);
  el("phone").addEventListener("click", function () { roast(""); });

  document.addEventListener("visibilitychange", function () {
    if (document.hidden) {
      leftAt = timer ? Date.now() : 0;
      return;
    }
    if (!leftAt || !timer) return;
    var seconds = Math.round((Date.now() - leftAt) / 1000);
    leftAt = 0;
    if (seconds >= 3) roast("You left for " + seconds + " seconds.");
  });

  render();
})();
`;
