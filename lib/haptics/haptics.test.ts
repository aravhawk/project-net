import { describe, expect, it, vi, type Mock } from "vitest";
import { detectHapticChannel, isIos, parseIosVersion } from "./detect";
import { hapticKindFromTarget, type ElementLike } from "./delegate";
import { createHaptics, type HapticsEnv } from "./engine";
import { HAPTIC_KINDS, HAPTIC_RANK, IOS_TICK_OFFSETS, MIN_GAP_MS, REPEAT_GAP_MS, VIBRATE_PATTERNS } from "./patterns";
import { HAPTICS_STORAGE_KEY, parseHapticsPreference, readHapticsPreference, serializeHapticsPreference, writeHapticsPreference } from "./preference";

const IPHONE_18 = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.2 Mobile/15E148 Safari/604.1";
const IPHONE_17_3 = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_3 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.3 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36";
const media = (coarse: boolean) => (q: string) => ({ matches: q === "(pointer: coarse)" && coarse });

describe("patterns", () => {
  it("covers every kind in every table", () => {
    for (const kind of HAPTIC_KINDS) {
      expect(VIBRATE_PATTERNS[kind]).toBeDefined();
      expect(IOS_TICK_OFFSETS[kind]).toBeDefined();
      expect(HAPTIC_RANK[kind]).toBeTypeOf("number");
    }
  });

  it("keeps every vibration short and every iOS sequence starting inside the gesture", () => {
    for (const kind of HAPTIC_KINDS) {
      const p = VIBRATE_PATTERNS[kind];
      const parts = typeof p === "number" ? [p] : p;
      expect(parts.every((n) => n > 0 && n <= 60)).toBe(true);
      expect(IOS_TICK_OFFSETS[kind][0]).toBe(0);
    }
  });

  it("ranks the vocabulary from light to heavy", () => {
    const ranks = HAPTIC_KINDS.map((k) => HAPTIC_RANK[k]);
    expect(ranks).toEqual([...ranks].sort((a, b) => a - b));
  });
});

describe("detectHapticChannel", () => {
  it("uses the Vibration API on touch devices", () => {
    expect(detectHapticChannel({ navigator: { vibrate: () => true, userAgent: ANDROID }, matchMedia: media(true) })).toBe("vibrate");
  });

  it("ignores navigator.vibrate on desktop, where it exists but does nothing", () => {
    expect(detectHapticChannel({ navigator: { vibrate: () => true, userAgent: "Mozilla/5.0 (X11; Linux x86_64) Chrome/130" }, matchMedia: media(false) })).toBeNull();
    expect(detectHapticChannel({ navigator: { vibrate: () => true }, matchMedia: null })).toBeNull();
  });

  it("uses the switch tick on iOS 17.4 and later", () => {
    expect(detectHapticChannel({ navigator: { userAgent: IPHONE_18, maxTouchPoints: 5 }, matchMedia: media(true) })).toBe("ios-switch");
  });

  it("is silent on older iOS", () => {
    expect(detectHapticChannel({ navigator: { userAgent: IPHONE_17_3, maxTouchPoints: 5 }, matchMedia: media(true) })).toBeNull();
  });

  it("recognises iPadOS in desktop-site mode", () => {
    const nav = { userAgent: IPAD_DESKTOP, platform: "MacIntel", maxTouchPoints: 5 };
    expect(isIos(nav)).toBe(true);
    expect(detectHapticChannel({ navigator: nav, matchMedia: media(true) })).toBe("ios-switch");
    expect(detectHapticChannel({ navigator: { ...nav, maxTouchPoints: 0 }, matchMedia: media(false) })).toBeNull();
  });

  it("is silent without a navigator or on other platforms", () => {
    expect(detectHapticChannel({})).toBeNull();
    expect(detectHapticChannel({ navigator: { userAgent: "Mozilla/5.0 (Windows NT 10.0) Firefox/130" } })).toBeNull();
  });

  it("never throws", () => {
    const hostile = {
      get vibrate(): unknown {
        throw new Error("blocked");
      },
    };
    expect(detectHapticChannel({ navigator: hostile as never })).toBeNull();
  });

  it("parses iOS versions", () => {
    expect(parseIosVersion(IPHONE_18)).toEqual({ major: 18, minor: 2 });
    expect(parseIosVersion(IPAD_DESKTOP)).toEqual({ major: 17, minor: 5 });
    expect(parseIosVersion(ANDROID)).toBeNull();
  });
});

describe("preference", () => {
  it("defaults to on and understands off", () => {
    expect(parseHapticsPreference(null)).toBe(true);
    expect(parseHapticsPreference(undefined)).toBe(true);
    expect(parseHapticsPreference("")).toBe(true);
    expect(parseHapticsPreference("garbage")).toBe(true);
    expect(parseHapticsPreference("on")).toBe(true);
    for (const off of ["off", "OFF", " off ", "0", "false"]) expect(parseHapticsPreference(off)).toBe(false);
  });

  it("round-trips through storage", () => {
    const data = new Map<string, string>();
    const storage = { getItem: (k: string) => data.get(k) ?? null, setItem: (k: string, v: string) => void data.set(k, v) };
    expect(readHapticsPreference(storage)).toBe(true);
    expect(writeHapticsPreference(storage, false)).toBe(true);
    expect(data.get(HAPTICS_STORAGE_KEY)).toBe(serializeHapticsPreference(false));
    expect(readHapticsPreference(storage)).toBe(false);
    writeHapticsPreference(storage, true);
    expect(readHapticsPreference(storage)).toBe(true);
  });

  it("survives blocked storage", () => {
    const blocked = {
      getItem: () => {
        throw new Error("denied");
      },
      setItem: () => {
        throw new Error("denied");
      },
    };
    expect(readHapticsPreference(blocked)).toBe(true);
    expect(writeHapticsPreference(blocked, false)).toBe(false);
    expect(readHapticsPreference(null)).toBe(true);
    expect(writeHapticsPreference(undefined, false)).toBe(false);
  });
});

function setup(overrides: Partial<HapticsEnv> = {}) {
  let t = 1000;
  const timers: { fn: () => void; at: number }[] = [];
  const env = {
    now: () => t,
    channel: () => "vibrate" as const,
    enabled: () => true,
    reducedMotion: () => false,
    hidden: () => false,
    userActive: () => true,
    vibrate: vi.fn(),
    tick: vi.fn(),
    schedule: (fn: () => void, ms: number) => void timers.push({ fn, at: t + ms }),
    ...overrides,
  } satisfies HapticsEnv;
  const haptics = createHaptics(env);
  return {
    env: env as typeof env & { vibrate: Mock; tick: Mock },
    play: haptics.play,
    playedWithin: haptics.playedWithin,
    advance(ms: number) {
      t += ms;
      for (const timer of timers.filter((x) => x.at <= t).sort((a, b) => a.at - b.at)) {
        timers.splice(timers.indexOf(timer), 1);
        timer.fn();
      }
    },
  };
}

describe("engine: vibrate channel", () => {
  it("maps each kind to its pattern", () => {
    const s = setup();
    for (const kind of HAPTIC_KINDS) {
      expect(s.play(kind)).toBe(true);
      s.advance(500);
    }
    expect(s.env.vibrate.mock.calls.map((c) => c[0])).toEqual(HAPTIC_KINDS.map((k) => VIBRATE_PATTERNS[k]));
    expect(s.env.tick).not.toHaveBeenCalled();
  });

  it("is silent without a channel", () => {
    const s = setup({ channel: () => null });
    expect(s.play("success")).toBe(false);
    expect(s.env.vibrate).not.toHaveBeenCalled();
  });

  it("is silent when the setting is off, reduced motion is on, the tab is hidden or there has been no gesture", () => {
    for (const off of [{ enabled: () => false }, { reducedMotion: () => true }, { hidden: () => true }, { userActive: () => false }]) {
      const s = setup(off);
      expect(s.play("error")).toBe(false);
      expect(s.env.vibrate).not.toHaveBeenCalled();
    }
  });

  it("reads the gates on every call, so a changed setting takes effect at once", () => {
    let on = true;
    const s = setup({ enabled: () => on });
    expect(s.play("selection")).toBe(true);
    on = false;
    s.advance(500);
    expect(s.play("selection")).toBe(false);
    on = true;
    s.advance(500);
    expect(s.play("selection")).toBe(true);
  });

  it("ignores unknown kinds", () => {
    const s = setup();
    expect(s.play("rumble" as never)).toBe(false);
  });

  it("never throws, even when the platform does", () => {
    const s = setup({
      vibrate: () => {
        throw new Error("boom");
      },
    });
    expect(() => s.play("success")).not.toThrow();
    expect(setup({ channel: () => { throw new Error("boom"); } }).play("tap")).toBe(false);
  });
});

describe("engine: rate limiting", () => {
  it("drops a second haptic inside the minimum gap", () => {
    const s = setup();
    expect(s.play("success")).toBe(true);
    s.advance(MIN_GAP_MS - 1);
    expect(s.play("selection")).toBe(false);
    expect(s.play("success")).toBe(false);
    expect(s.env.vibrate).toHaveBeenCalledTimes(1);
  });

  it("lets a stronger haptic cut in", () => {
    const s = setup();
    s.play("selection");
    s.advance(10);
    expect(s.play("error")).toBe(true);
    expect(s.env.vibrate).toHaveBeenLastCalledWith(VIBRATE_PATTERNS.error);
  });

  it("does not repeat the same kind inside the repeat window", () => {
    const s = setup();
    expect(s.play("selection")).toBe(true);
    s.advance(MIN_GAP_MS + 5);
    expect(s.play("selection")).toBe(false);
    s.advance(REPEAT_GAP_MS);
    expect(s.play("selection")).toBe(true);
  });

  it("allows a different kind once the minimum gap has passed", () => {
    const s = setup();
    s.play("selection");
    s.advance(MIN_GAP_MS);
    expect(s.play("tap")).toBe(true);
  });

  it("coalesces a burst (a held or hammered control) into a few haptics", () => {
    const s = setup();
    let played = 0;
    for (let i = 0; i < 100; i++) {
      if (s.play("selection")) played++;
      s.advance(10); // 100 calls over one second
    }
    expect(played).toBeLessThanOrEqual(10);
    expect(played).toBeGreaterThan(0);
  });
});

describe("engine: playedWithin", () => {
  it("is false before anything has played", () => {
    expect(setup().playedWithin("selection", 1000)).toBe(false);
  });

  it("is true for a haptic at least as strong, inside the window, and false after it", () => {
    const s = setup();
    s.play("success");
    expect(s.playedWithin("success", 1000)).toBe(true);
    expect(s.playedWithin("selection", 1000)).toBe(true);
    s.advance(1001);
    expect(s.playedWithin("success", 1000)).toBe(false);
  });

  it("is false when the last haptic was lighter than the one asked about", () => {
    const s = setup();
    s.play("selection");
    expect(s.playedWithin("success", 1000)).toBe(false);
  });
});

describe("engine: iOS switch channel", () => {
  const ios = { channel: () => "ios-switch" as const };

  it("ticks once, inside the gesture, for a light kind", () => {
    const s = setup(ios);
    s.play("selection");
    expect(s.env.tick).toHaveBeenCalledTimes(1);
    s.advance(500);
    expect(s.env.tick).toHaveBeenCalledTimes(1);
    expect(s.env.vibrate).not.toHaveBeenCalled();
  });

  it("spaces extra ticks for stronger kinds", () => {
    for (const kind of HAPTIC_KINDS) {
      const s = setup(ios);
      s.play(kind);
      expect(s.env.tick).toHaveBeenCalledTimes(1);
      s.advance(1000);
      expect(s.env.tick).toHaveBeenCalledTimes(IOS_TICK_OFFSETS[kind].length);
    }
  });

  it("cancels ticks still waiting when a newer haptic arrives, and when the tab is hidden", () => {
    const s = setup(ios);
    s.play("error");
    s.advance(30);
    s.play("heavy");
    s.advance(1000);
    // error: 1 immediate. heavy: 1 immediate + 1 scheduled. error's later ticks were cancelled.
    expect(s.env.tick).toHaveBeenCalledTimes(3);

    let hidden = false;
    const h = setup({ ...ios, hidden: () => hidden });
    h.play("success");
    hidden = true;
    h.advance(1000);
    expect(h.env.tick).toHaveBeenCalledTimes(1);
  });
});

describe("hapticKindFromTarget", () => {
  const el = (attrs: Record<string, string>, opts: { disabled?: boolean; parent?: ElementLike | null } = {}): ElementLike => {
    const self: ElementLike = {
      getAttribute: (n) => attrs[n] ?? null,
      matches: () => Boolean(opts.disabled),
      closest: (sel) => (sel === "[data-haptic]" && "data-haptic" in attrs ? self : (opts.parent?.closest(sel) ?? null)),
    };
    return self;
  };

  it("finds the nearest data-haptic above the target", () => {
    const button = el({ "data-haptic": "heavy" });
    expect(hapticKindFromTarget(el({}, { parent: button }))).toBe("heavy");
  });

  it("returns one kind for nested attributes (the nearest wins), never two", () => {
    const outer = el({ "data-haptic": "tap" });
    const inner = el({ "data-haptic": "selection" }, { parent: outer });
    expect(hapticKindFromTarget(inner)).toBe("selection");
  });

  it("ignores disabled hosts, unknown kinds and non-elements", () => {
    expect(hapticKindFromTarget(el({ "data-haptic": "success" }, { disabled: true }))).toBeNull();
    expect(hapticKindFromTarget(el({ "data-haptic": "rumble" }))).toBeNull();
    expect(hapticKindFromTarget(el({}))).toBeNull();
    expect(hapticKindFromTarget(null)).toBeNull();
    expect(hapticKindFromTarget(document_like())).toBeNull();
  });
});

function document_like() {
  return { nodeType: 9 };
}
