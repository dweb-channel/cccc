import { TriggerMenuItem } from "@ui-sdk/react/trigger-menu";
import { composerSuggestionKey } from "./composerSuggestionKey";
import { Fragment } from "react";
import { useTranslation } from "react-i18next";

import { classNames } from "../../utils/classNames";
import type { ComposerMentionSuggestion } from "./chatMentionSuggestions";

type ChatMentionMenuProps = {
  items: ComposerMentionSuggestion[];
  status?: "loading" | "incomplete";
};

function taskStatusLabelKey(status: string | undefined) {
  switch (status) {
    case "active":
      return "taskRefStateActive";
    case "planned":
      return "taskRefStatePlanned";
    case "done":
      return "taskRefStateDone";
  }
}

export function ChatMentionMenu({ items, status }: ChatMentionMenuProps) {
  const { t } = useTranslation("chat");
  const hasTasks = items.some((item) => item.kind === "task");

  return (
    <>
      {status ? (
        <div role="status" className="px-4 py-2 text-xs text-[var(--color-text-secondary)]">
          {t(status === "loading" ? "connectMentionLoading" : "connectMentionIncomplete")}
        </div>
      ) : null}
      {items.map((item, index) => {
        const startsSection = hasTasks && item.kind !== items[index - 1]?.kind;
        const isTask = item.kind === "task";
        const taskStatus = isTask ? taskStatusLabelKey(item.taskStatus) : undefined;
        return (
          <Fragment key={composerSuggestionKey(item)}>
            {startsSection ? (
              <div
                aria-hidden="true"
                className="px-4 py-1.5 text-xs font-semibold text-[var(--color-text-secondary)]"
              >
                {t(isTask ? "taskMentionTasks" : "taskMentionGroups")}
              </div>
            ) : null}
            <TriggerMenuItem
              render={<button type="button" />}
              value={composerSuggestionKey(item)}
              label={item.label}
              className="relative w-full text-left px-4 py-3 text-sm outline-none data-highlighted:bg-[var(--glass-tab-bg)]"
            >
              <div className="flex items-center gap-2 min-w-0">
                <span
                  aria-hidden={!isTask || undefined}
                  className="opacity-70 flex-shrink-0 font-semibold"
                >
                  {isTask ? item.value : item.kind === "group" ? "#" : "@"}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex min-w-0 items-center gap-2">
                    <div
                      className={classNames(
                        "min-w-0 flex-1 text-sm leading-5",
                        isTask ? "truncate" : "break-words",
                      )}
                    >
                      {item.label}
                    </div>
                    {taskStatus ? (
                      <span
                        className="shrink-0 whitespace-nowrap rounded-md border border-current px-1.5 text-xs font-semibold"
                        data-lcd-tag
                      >
                        {t(taskStatus)}
                      </span>
                    ) : null}
                    {item.badgeKind ? (
                      <span
                        className="shrink-0 rounded-full border px-1.5 py-0.5 text-xs font-semibold leading-none"
                        data-lcd-tag
                      >
                        {item.badgeKind === "remote"
                          ? t("remoteBadge", { defaultValue: "Remote" })
                          : item.badgeKind}
                      </span>
                    ) : null}
                  </div>
                  {item.remote && !item.remote.fresh ? (
                    <div className="text-xs text-[var(--color-text-tertiary)]">
                      {t("connectMentionStale")}
                    </div>
                  ) : null}
                  {item.description ? (
                    <div className="line-clamp-2 break-words text-xs leading-4" data-lcd-hint>
                      {item.description}
                    </div>
                  ) : null}
                  {item.meta ? (
                    <div className="truncate text-xs leading-4" data-lcd-hint>
                      {item.meta}
                    </div>
                  ) : null}
                </div>
              </div>
            </TriggerMenuItem>
          </Fragment>
        );
      })}
    </>
  );
}
