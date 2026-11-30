import { useCallback, useEffect, useId, useRef, useState } from "react";
import type {
  CSSProperties,
  FocusEvent as ReactFocusEvent,
  HTMLAttributes,
  MouseEvent as ReactMouseEvent,
  PointerEvent as ReactPointerEvent,
  ReactNode,
} from "react";
import {
  FloatingPortal,
  autoUpdate,
  flip,
  offset,
  shift,
  useDismiss,
  useFloating,
  useInteractions,
} from "@floating-ui/react";
import { useTranslation } from "react-i18next";
import type { ActorUsageLimits } from "../../types";
import { isMousePointer, useHoverIntent } from "../../hooks/useHoverIntent";
import { useMediaQuery } from "../../hooks/useMediaQuery";
import { classNames } from "../../utils/classNames";
import { ActorUsageSummary } from "./ActorUsageSummary";

/** Pointer or focus resting this long on a member opens its label. */
export const USAGE_LABEL_DELAY_MS = 150;
/** Resting this long on an open label expands it into the usage card. */
export const USAGE_EXPAND_DELAY_MS = 700;
/** A touch held this long opens the usage card instead of the member. */
export const USAGE_LONG_PRESS_MS = 450;
const CLOSE_DELAY_MS = 180;

type Level = 0 | 1 | 2;
type ReferenceProps = (userProps?: HTMLAttributes<HTMLElement>) => Record<string, unknown>;

/**
 * A member's label that grows into its usage card. Level 1 is the small label (name and
 * state); resting on it, clicking it, or holding a touch on the member expands it into
 * level 2, the subscription usage its runtime last reported.
 */
export function MemberUsagePopover({
  label,
  usage,
  children,
}: {
  label: ReactNode;
  usage: ActorUsageLimits | null | undefined;
  children: (
    getReferenceProps: ReferenceProps,
    setReference: (node: HTMLElement | null) => void,
  ) => ReactNode;
}) {
  const [level, setLevel] = useState<Level>(0);
  const cardId = useId();
  const open = level > 0;
  const setOpen = useCallback(
    (next: boolean) => setLevel((current) => (next ? (current === 0 ? 1 : current) : 0)),
    [],
  );
  const { refs, floatingStyles, context } = useFloating({
    open,
    onOpenChange: setOpen,
    placement: "top",
    middleware: [offset(8), flip(), shift({ padding: 8 })],
    whileElementsMounted: autoUpdate,
    strategy: "fixed",
  });
  const dismiss = useDismiss(context);
  const { getReferenceProps, getFloatingProps } = useInteractions([dismiss]);
  const hover = useHoverIntent(setOpen, {
    openDelayMs: USAGE_LABEL_DELAY_MS,
    closeDelayMs: CLOSE_DELAY_MS,
  });

  // Hover intent: a label left open grows into the card.
  useEffect(() => {
    if (level !== 1) return;
    // Only a label still open grows; one closed in the meantime stays closed.
    const timer = window.setTimeout(
      () => setLevel((current) => (current === 1 ? 2 : current)),
      USAGE_EXPAND_DELAY_MS,
    );
    return () => window.clearTimeout(timer);
  }, [level]);

  const longPress = useRef<number | null>(null);
  const suppressClick = useRef(false);
  const cancelLongPress = useCallback(() => {
    if (longPress.current === null) return;
    window.clearTimeout(longPress.current);
    longPress.current = null;
  }, []);
  useEffect(() => cancelLongPress, [cancelLongPress]);

  const referenceProps: ReferenceProps = (userProps = {}) => {
    const { onClick, ...rest } = userProps;
    return getReferenceProps({
      ...rest,
      "aria-expanded": level === 2,
      "aria-controls": level === 2 ? cardId : undefined,
      onPointerEnter: (event: ReactPointerEvent<HTMLElement>) => {
        if (isMousePointer(event)) hover.scheduleOpen();
      },
      onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
        if (isMousePointer(event)) hover.scheduleClose();
      },
      onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
        // A held press need not end in a click; a new press starts fresh.
        suppressClick.current = false;
        if (isMousePointer(event)) return;
        cancelLongPress();
        longPress.current = window.setTimeout(() => {
          longPress.current = null;
          suppressClick.current = true;
          setLevel(2);
        }, USAGE_LONG_PRESS_MS);
      },
      onPointerUp: cancelLongPress,
      onPointerCancel: cancelLongPress,
      onContextMenu: (event: ReactMouseEvent<HTMLElement>) => {
        // The held touch opened the card; the platform menu would cover it.
        if (suppressClick.current) event.preventDefault();
      },
      onFocus: (event: ReactFocusEvent<HTMLElement>) => {
        if (focusVisible(event.currentTarget)) setOpen(true);
      },
      onBlur: () => hover.scheduleClose(),
      onClick: (event: ReactMouseEvent<HTMLElement>) => {
        if (suppressClick.current) {
          suppressClick.current = false;
          event.preventDefault();
          return;
        }
        onClick?.(event as never);
      },
    });
  };

  return (
    <>
      {children(referenceProps, refs.setReference)}
      <FloatingPortal>
        {open ? (
          <UsagePopoverSurface
            level={level}
            label={label}
            usage={usage}
            cardId={cardId}
            setFloating={refs.setFloating}
            style={floatingStyles}
            positioned={context.isPositioned}
            floatingProps={getFloatingProps({
              onPointerEnter: hover.cancel,
              onPointerLeave: (event: ReactPointerEvent<HTMLElement>) => {
                if (isMousePointer(event)) hover.scheduleClose();
              },
            })}
            onExpand={() => setLevel(2)}
          />
        ) : null}
      </FloatingPortal>
    </>
  );
}

/**
 * The open popover. Mounted only while open, so a row of members holds no motion listener
 * until one of them shows its label.
 */
function UsagePopoverSurface({
  level,
  label,
  usage,
  cardId,
  setFloating,
  style,
  positioned,
  floatingProps,
  onExpand,
}: {
  level: Level;
  label: ReactNode;
  usage: ActorUsageLimits | null | undefined;
  cardId: string;
  setFloating: (node: HTMLElement | null) => void;
  style: CSSProperties;
  positioned: boolean;
  floatingProps: Record<string, unknown>;
  onExpand: () => void;
}) {
  const { t } = useTranslation("actors");
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");
  const expanded = level === 2;
  return (
    <div
      ref={setFloating}
      style={style}
      {...floatingProps}
      role={expanded ? "dialog" : undefined}
      aria-label={expanded ? t("usageCardLabel", { defaultValue: "Usage" }) : undefined}
      data-usage-popover-level={level}
      data-motion={reducedMotion ? "reduced" : "full"}
      className={classNames(
        "z-max overflow-hidden rounded-lg border border-[var(--glass-border-subtle)] bg-[var(--color-bg-primary)] text-xs text-[var(--color-text-primary)] shadow-xl",
        !reducedMotion && "transition-[width,max-width,border-radius] duration-200 ease-out",
        expanded ? "w-[min(18rem,calc(100vw-16px))]" : "max-w-[220px]",
        positioned ? "opacity-100" : "opacity-0",
      )}
    >
      <button
        type="button"
        className="block w-full px-2 py-1 text-left"
        aria-expanded={expanded}
        aria-controls={cardId}
        onClick={onExpand}
      >
        {label}
      </button>
      {/* Rows animate from 0fr to 1fr, so the card unfolds to its own height. */}
      <div
        id={cardId}
        data-usage-card
        aria-hidden={!expanded}
        className={classNames(
          "grid",
          !reducedMotion && "transition-[grid-template-rows,opacity] duration-200 ease-out",
          expanded ? "grid-rows-[1fr] opacity-100" : "grid-rows-[0fr] opacity-0",
        )}
      >
        <div className="min-h-0 overflow-hidden">
          {expanded ? (
            <div className="border-t border-[var(--glass-border-subtle)] px-2.5 pb-2.5 pt-2">
              <ActorUsageSummary usage={usage} />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}

/** Keyboard focus opens the label; a pointer's focus does not. */
function focusVisible(element: HTMLElement): boolean {
  try {
    return element.matches(":focus-visible");
  } catch {
    return false;
  }
}
