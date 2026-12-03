import { useSyncExternalStore, type PointerEventHandler } from "react";
import {
  clampSidebarWidth,
  SIDEBAR_MAX_VIEWPORT_PERCENT,
  SIDEBAR_MAX_WIDTH,
  SIDEBAR_MIN_WIDTH,
} from "../../stores/useUIStore";
import { classNames } from "../../utils/classNames";
import { panelArrowDelta } from "../../utils/sidePanelLayout";

function subscribeViewport(notify: () => void) {
  window.addEventListener("resize", notify);
  return () => window.removeEventListener("resize", notify);
}

const viewportLimit = () =>
  clampSidebarWidth(Math.floor((window.innerWidth * SIDEBAR_MAX_VIEWPORT_PERCENT) / 100));

export function SidebarResizeHandle({
  width,
  controls,
  onResize,
  resizing,
  label,
  onPointerDown,
}: {
  width: number;
  controls: string;
  onResize: (width: number) => void;
  resizing: boolean;
  label: string;
  onPointerDown: PointerEventHandler<HTMLDivElement>;
}) {
  const max = useSyncExternalStore(subscribeViewport, viewportLimit, () => SIDEBAR_MAX_WIDTH);
  const current = Math.min(width, max);
  return (
    <div
      className="absolute inset-y-0 right-0 z-20 hidden w-4 translate-x-1/2 cursor-col-resize items-center justify-center md:flex group/resize-handle focus-visible:outline-2 focus-visible:outline-[var(--color-border-focus)]"
      onPointerDown={onPointerDown}
      onKeyDown={(event) => {
        const delta = panelArrowDelta(event.key);
        if (!delta) return;
        event.preventDefault();
        onResize(Math.min(max, clampSidebarWidth(current + delta)));
      }}
      role="separator"
      tabIndex={0}
      aria-controls={controls}
      aria-orientation="vertical"
      aria-label={label}
      aria-valuemin={SIDEBAR_MIN_WIDTH}
      aria-valuemax={max}
      aria-valuenow={current}
      data-resizing={resizing || undefined}
    >
      <div
        data-resize-grip
        className={classNames(
          "h-14 w-[3px] rounded-full transition-all duration-300 ease-out-expo group-hover/resize-handle:h-20 group-hover/resize-handle:w-[5px]",
          resizing
            ? "h-20 w-[5px] bg-[rgb(35,36,37)] shadow-[0_0_12px_rgba(17,24,39,0.25)] dark:bg-white dark:shadow-[0_0_12px_rgba(255,255,255,0.25)]"
            : "bg-black/10 group-hover/resize-handle:bg-black/30 group-hover/resize-handle:shadow-[0_0_8px_rgba(0,0,0,0.05)] dark:bg-white/10 dark:group-hover/resize-handle:bg-white/30 dark:group-hover/resize-handle:shadow-[0_0_8px_rgba(255,255,255,0.05)]",
        )}
      />
    </div>
  );
}
