"use client";

import { useSyncExternalStore } from "react";

/**
 * Which way a phone is turned on its side, named by where the phone's own
 * top edge ends up:
 * - "left":  rotated counter-clockwise (top edge on the left of the screen)
 * - "right": rotated clockwise (top edge on the right of the screen)
 * null when the phone is upright, or the device isn't a touch phone/tablet
 * (desktop windows keep the portrait layout).
 */
export type LandscapeSide = "left" | "right";

const LANDSCAPE_TOUCH_QUERY = "(orientation: landscape) and (hover: none) and (pointer: coarse)";

/** Device rotation in degrees, 90 = counter-clockwise, 270 = clockwise. */
function rotationAngle(): number {
  // window.orientation is deprecated but still present on iOS Safari and
  // Android Chrome, and is the one value both agree on: 90 = rotated
  // counter-clockwise, -90 = clockwise. Fall back to the Screen Orientation
  // API, whose angle follows the same direction on Android.
  const legacy = (window as Window & { orientation?: unknown }).orientation;
  if (typeof legacy === "number") return legacy;
  return screen.orientation?.angle ?? 0;
}

function getSnapshot(): LandscapeSide | null {
  if (!window.matchMedia(LANDSCAPE_TOUCH_QUERY).matches) return null;
  const angle = ((rotationAngle() % 360) + 360) % 360;
  return angle === 270 ? "right" : "left";
}

function getServerSnapshot(): LandscapeSide | null {
  return null;
}

function subscribe(onChange: () => void): () => void {
  const media = window.matchMedia(LANDSCAPE_TOUCH_QUERY);
  media.addEventListener("change", onChange);
  window.addEventListener("orientationchange", onChange);
  window.addEventListener("resize", onChange);
  screen.orientation?.addEventListener("change", onChange);
  return () => {
    media.removeEventListener("change", onChange);
    window.removeEventListener("orientationchange", onChange);
    window.removeEventListener("resize", onChange);
    screen.orientation?.removeEventListener("change", onChange);
  };
}

export function useLandscapeSide(): LandscapeSide | null {
  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
