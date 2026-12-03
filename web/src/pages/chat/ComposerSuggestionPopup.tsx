import { TriggerMenuContent } from "@ui-sdk/react/trigger-menu";
import type { ReactNode } from "react";
import { useComposerMenuHeight } from "./useComposerMenuHeight";

export function ComposerSuggestionPopup({
  anchor,
  active,
  commands,
  onLoadMore,
  children,
}: {
  anchor?: Pick<Element, "getBoundingClientRect">;
  active: boolean;
  commands: boolean;
  onLoadMore?: () => void;
  children: ReactNode;
}) {
  const ref = useComposerMenuHeight(active);
  return (
    <TriggerMenuContent
      keepMounted
      ref={ref}
      anchor={anchor}
      side="top"
      align="start"
      sideOffset={8}
      collisionPadding={8}
      data-lcd-menu
      className={`glass-panel z-30 mb-3 max-h-[min(15rem,var(--available-height))] max-w-[calc(100vw-1rem)] overflow-auto rounded-2xl border shadow-2xl scrollbar-subtle ${commands ? "w-[min(18rem,calc(100vw-1rem))]" : "w-[var(--anchor-width)] sm:w-80"}`}
      onScroll={
        onLoadMore &&
        ((event) => {
          const list = event.currentTarget;
          if (list.scrollHeight - list.scrollTop - list.clientHeight <= 24) onLoadMore();
        })
      }
    >
      {active && children}
    </TriggerMenuContent>
  );
}
