import { describe, expect, it } from "vitest";
import { UPDATE_CHECK_MS, UPDATE_QUIET_MS, installMode, isIosDevice, isStandalone, shouldCheckForUpdate, shouldShowUpdatePrompt } from "./install";

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1";
const IPAD_DESKTOP = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Safari/605.1.15";
const MAC = IPAD_DESKTOP;
const ANDROID = "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Mobile Safari/537.36";

describe("isIosDevice", () => {
  it("recognizes iPhone, iPad and iPadOS in desktop mode", () => {
    expect(isIosDevice(IPHONE, "iPhone", 5)).toBe(true);
    expect(isIosDevice("Mozilla/5.0 (iPad; CPU OS 17_5 like Mac OS X)", "iPad", 5)).toBe(true);
    expect(isIosDevice(IPAD_DESKTOP, "MacIntel", 5)).toBe(true);
  });
  it("does not mistake a Mac or an Android phone for one", () => {
    expect(isIosDevice(MAC, "MacIntel", 0)).toBe(false);
    expect(isIosDevice(ANDROID, "Linux armv8l", 5)).toBe(false);
  });
});

describe("isStandalone", () => {
  it("is true for the display-mode query or Safari's flag", () => {
    expect(isStandalone(true, undefined)).toBe(true);
    expect(isStandalone(false, true)).toBe(true);
    expect(isStandalone(false, false)).toBe(false);
    expect(isStandalone(false, undefined)).toBe(false);
  });
});

describe("installMode", () => {
  const base = { standalone: false, installed: false, hasPrompt: false, ios: false };
  it("offers the browser prompt when one is waiting", () => {
    expect(installMode({ ...base, hasPrompt: true })).toBe("prompt");
  });
  it("offers the Add to Home Screen steps on iOS, where there is no prompt", () => {
    expect(installMode({ ...base, ios: true })).toBe("ios");
  });
  it("offers nothing elsewhere (no prompt, not iOS)", () => {
    expect(installMode(base)).toBeNull();
  });
  it("offers nothing once installed or running as the installed app", () => {
    expect(installMode({ ...base, hasPrompt: true, standalone: true })).toBeNull();
    expect(installMode({ ...base, ios: true, standalone: true })).toBeNull();
    expect(installMode({ ...base, hasPrompt: true, installed: true })).toBeNull();
  });
});

describe("update prompt timing", () => {
  const now = 1_700_000_000_000;
  it("shows unless it was dismissed recently", () => {
    expect(shouldShowUpdatePrompt(null, now)).toBe(true);
    expect(shouldShowUpdatePrompt(now - 1000, now)).toBe(false);
    expect(shouldShowUpdatePrompt(now - UPDATE_QUIET_MS, now)).toBe(true);
  });
  it("ignores a dismissal timestamp from the future (a bad clock)", () => {
    expect(shouldShowUpdatePrompt(now + 10_000, now)).toBe(true);
    expect(shouldShowUpdatePrompt(Number.NaN, now)).toBe(true);
  });
  it("checks for a new worker at most every 30 minutes", () => {
    expect(shouldCheckForUpdate(now - 60_000, now)).toBe(false);
    expect(shouldCheckForUpdate(now - UPDATE_CHECK_MS, now)).toBe(true);
    expect(shouldCheckForUpdate(now + 5_000, now)).toBe(true);
  });
});
