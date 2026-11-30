import type { ActorUsageLimits, ActorUsageWindow } from "../types";

/** The daemon's report, or null when it is absent or not shaped like one. */
export function readActorUsageLimits(value: unknown): ActorUsageLimits | null {
  if (!value || typeof value !== "object") return null;
  const record = value as Partial<ActorUsageLimits>;
  if (!Array.isArray(record.windows) || typeof record.updated_at !== "string") return null;
  const windows = record.windows.filter(
    (window): window is ActorUsageWindow =>
      !!window &&
      typeof window.id === "string" &&
      typeof window.used_percent === "number" &&
      Number.isFinite(window.used_percent),
  );
  return {
    windows,
    plan: typeof record.plan === "string" ? record.plan : null,
    source: typeof record.source === "string" ? record.source : "",
    updated_at: record.updated_at,
  };
}

/** Two reports are the same when the runtime reported them at the same time. */
export function sameActorUsageLimits(
  a: ActorUsageLimits | null | undefined,
  b: ActorUsageLimits | null | undefined,
): boolean {
  return (a?.updated_at ?? null) === (b?.updated_at ?? null);
}

/** Bar width: the used share, kept within the bar even past the limit. */
export function usageBarPercent(window: ActorUsageWindow): number {
  return Math.min(100, Math.max(0, window.used_percent));
}

/** "2h 05m", "3d 4h", "12m"; null once the moment has passed or is unknown. */
export function formatDurationUntil(iso: string | null | undefined, now: number): string | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at) || at <= now) return null;
  const minutes = Math.ceil((at - now) / 60_000);
  const days = Math.floor(minutes / 1_440);
  const hours = Math.floor((minutes % 1_440) / 60);
  const rest = minutes % 60;
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${String(rest).padStart(2, "0")}m`;
  return `${rest}m`;
}

/** Whole minutes since a moment, never negative; null when unknown. */
export function minutesSince(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const at = Date.parse(iso);
  if (!Number.isFinite(at)) return null;
  return Math.max(0, Math.floor((now - at) / 60_000));
}

/** The label key and values for a window: a known one by its id, any other by its length. */
export function usageWindowLabel(window: ActorUsageWindow): {
  key: string;
  values?: Record<string, number>;
} {
  if (["five_hour", "seven_day", "thirty_day"].includes(window.label_key)) {
    return { key: `usageWindow.${window.label_key}` };
  }
  const minutes = Number(window.window_minutes || 0);
  if (minutes > 0 && minutes % 1_440 === 0) {
    return { key: "usageWindow.days", values: { count: minutes / 1_440 } };
  }
  if (minutes > 0 && minutes % 60 === 0) {
    return { key: "usageWindow.hours", values: { count: minutes / 60 } };
  }
  if (minutes > 0) return { key: "usageWindow.minutes", values: { count: minutes } };
  return { key: "usageWindow.other" };
}
