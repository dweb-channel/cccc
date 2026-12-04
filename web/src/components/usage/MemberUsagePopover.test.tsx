// @vitest-environment happy-dom
import { act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import type { ActorUsageLimits } from "../../types";
import {
  MemberUsagePopover,
  USAGE_EXPAND_DELAY_MS,
  USAGE_LABEL_DELAY_MS,
  USAGE_LONG_PRESS_MS,
} from "./MemberUsagePopover";

vi.mock("react-i18next", () => ({
  useTranslation: () => ({
    t: (key: string, options?: Record<string, unknown>) =>
      options?.count !== undefined ? `${key}:${String(options.count)}` : key,
    i18n: { language: "en" },
  }),
}));

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true });

const usage: ActorUsageLimits = {
  windows: [
    {
      id: "five_hour",
      label_key: "five_hour",
      window_minutes: 300,
      used_percent: 100,
      resets_at: "2026-11-30T12:00:00Z",
      reached: true,
      stale: false,
    },
    {
      id: "seven_day",
      label_key: "seven_day",
      window_minutes: 10080,
      used_percent: 27,
      resets_at: "2026-12-03T00:00:00Z",
      reached: false,
      stale: false,
    },
  ],
  plan: null,
  source: "claude_statusline",
  updated_at: "2026-11-30T09:57:00Z",
};

let host: HTMLDivElement;
let root: Root;
let reducedMotion = false;
const onClick = vi.fn();

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date("2026-11-30T10:00:00Z"));
  reducedMotion = false;
  onClick.mockReset();
  vi.spyOn(window, "matchMedia").mockImplementation(
    (query) =>
      ({
        matches: query.includes("prefers-reduced-motion") && reducedMotion,
        media: query,
        addEventListener: () => {},
        removeEventListener: () => {},
      }) as unknown as MediaQueryList,
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

async function render(value: ActorUsageLimits | null = usage) {
  await act(async () =>
    root.render(
      <MemberUsagePopover label="dev · Running" usage={value}>
        {(getReferenceProps, setReference) => (
          <button ref={setReference} type="button" {...getReferenceProps({ onClick })}>
            dev
          </button>
        )}
      </MemberUsagePopover>,
    ),
  );
}

const member = () => host.querySelector("button")!;
const popover = () => document.querySelector<HTMLElement>("[data-usage-popover-level]");
const pointer = (type: string, pointerType: string) =>
  act(async () => {
    member().dispatchEvent(
      new PointerEvent(type, { bubbles: true, pointerType, relatedTarget: document.body }),
    );
  });
const advance = (ms: number) =>
  act(async () => {
    vi.advanceTimersByTime(ms);
  });

it("does not grow a label the pointer already left", async () => {
  await render();
  await pointer("pointerover", "mouse");
  await advance(USAGE_LABEL_DELAY_MS);
  await pointer("pointerout", "mouse");
  await advance(USAGE_EXPAND_DELAY_MS * 2);
  expect(popover()).toBeNull();
});

it("animates the expansion unless the system asks for reduced motion", async () => {
  await render();
  await pointer("pointerover", "mouse");
  await advance(USAGE_LABEL_DELAY_MS);
  await advance(USAGE_EXPAND_DELAY_MS);
  expect(popover()?.dataset.usagePopoverLevel).toBe("2");
  expect(popover()?.dataset.motion).toBe("full");
  expect(popover()?.querySelector("[data-usage-card]")?.className).toContain("transition-");

  await pointer("pointerout", "mouse");
  await advance(1_000);
  expect(popover()).toBeNull();

  reducedMotion = true;
  await act(async () => root.unmount());
  root = createRoot(host);
  await render();
  await pointer("pointerover", "mouse");
  await advance(USAGE_LABEL_DELAY_MS);
  await advance(USAGE_EXPAND_DELAY_MS);
  expect(popover()?.dataset.motion).toBe("reduced");
  expect(popover()?.className).not.toContain("transition-");
  expect(popover()?.querySelector("[data-usage-card]")?.className).not.toContain("transition-");
  expect(popover()?.querySelector("[data-usage-summary]")).not.toBeNull();
});

it("lets the next tap open the member when a held touch ended without a click", async () => {
  await render();
  await pointer("pointerdown", "touch");
  await advance(USAGE_LONG_PRESS_MS);
  await pointer("pointercancel", "touch");
  // The platform swallowed the click of the held press; the next tap is a new one.
  await pointer("pointerdown", "touch");
  await pointer("pointerup", "touch");
  await act(async () => member().click());
  expect(onClick).toHaveBeenCalledOnce();
});

it("opens the usage card from a held touch and keeps the tap from opening the member", async () => {
  await render();
  // A plain tap still opens the member, as before.
  await pointer("pointerdown", "touch");
  await pointer("pointerup", "touch");
  await act(async () => member().click());
  expect(onClick).toHaveBeenCalledOnce();
  expect(popover()).toBeNull();

  await pointer("pointerdown", "touch");
  await advance(USAGE_LONG_PRESS_MS);
  expect(popover()?.dataset.usagePopoverLevel).toBe("2");
  await pointer("pointerup", "touch");
  await act(async () => member().click());
  expect(onClick).toHaveBeenCalledOnce();
  // Touch pointers never trigger the hover label.
  expect(popover()?.dataset.usagePopoverLevel).toBe("2");
});
