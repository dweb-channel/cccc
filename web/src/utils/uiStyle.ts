/**
 * Appearance choices per browser. Preview is the only interface style. Motion is always on
 * and is not a preference: only the system's reduced-motion setting stills it.
 */
export type UiStyle = "preview";
export type UiStylePrefs = { style: UiStyle };

export const DEFAULT_UI_STYLE_PREFS: UiStylePrefs = { style: "preview" };

function reducedMotionQuery(): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia("(prefers-reduced-motion: reduce)");
}

/**
 * `data-lcd-motion` is off only while the system asks for reduced motion, so each still
 * form needs one rule.
 */
export function applyUiStylePrefs(prefs: UiStylePrefs = DEFAULT_UI_STYLE_PREFS) {
  if (typeof document === "undefined") return;
  const root = document.documentElement;
  root.dataset.uiStyle = prefs.style;
  root.dataset.lcdMotion = reducedMotionQuery()?.matches ? "off" : "on";
}

reducedMotionQuery()?.addEventListener?.("change", () => applyUiStylePrefs());
