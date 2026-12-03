import { useEffect } from "react";
import { TriggerMenuItem } from "@ui-sdk/react/trigger-menu";
import { composerSuggestionKey } from "./composerSuggestionKey";
import { useTranslation } from "react-i18next";
import { classNames } from "../../utils/classNames";
import { BUILTIN_SLASH_DESCRIPTION_KEYS } from "../../utils/builtinSlashCommands";
import { slashCommandDisplayKind, type SlashCommandItem } from "../../utils/slashCommands";

export function SlashCommandMenu(props: {
  isDark: boolean;
  suggestions: SlashCommandItem[];
  onLoadMore?: () => void;
  loadMoreLabel: string;
}) {
  const { isDark, suggestions, onLoadMore, loadMoreLabel } = props;
  const { t } = useTranslation("chat");
  return (
    <>
      {suggestions.map((item, index) => {
        const descriptionKey = BUILTIN_SLASH_DESCRIPTION_KEYS.get(item.capabilityId || "");
        const description = descriptionKey ? t(descriptionKey) : item.description;
        return (
          <TriggerMenuItem
            render={<button type="button" />}
            key={composerSuggestionKey(item)}
            value={composerSuggestionKey(item)}
            label={item.command}
            className={({ highlighted: isSelected }) =>
              classNames(
                "relative w-full px-4 py-3 text-left text-sm outline-none transition-colors",
                isDark
                  ? "border-b border-white/5 text-slate-200"
                  : "border-b border-black/5 text-gray-700",
                isSelected
                  ? isDark
                    ? "bg-white/10 font-medium text-white shadow-[inset_3px_0_0_rgba(203,213,225,0.9),inset_0_0_0_1px_rgba(255,255,255,0.14)]"
                    : "bg-slate-100 font-medium text-slate-950 shadow-[inset_3px_0_0_rgba(71,85,105,0.82),inset_0_0_0_1px_rgba(71,85,105,0.18)]"
                  : isDark
                    ? "hover:bg-white/5"
                    : "hover:bg-gray-50",
              )
            }
          >
            {({ highlighted }) => (
              <SlashCommandDetails
                item={item}
                description={description}
                isDark={isDark}
                isSelected={highlighted}
                onReachEnd={index === suggestions.length - 1 ? onLoadMore : undefined}
              />
            )}
          </TriggerMenuItem>
        );
      })}
      {onLoadMore ? (
        <div
          className={classNames(
            "px-4 py-2 text-center text-xs",
            isDark ? "text-slate-500" : "text-gray-400",
          )}
          data-lcd-hint
        >
          {loadMoreLabel}
        </div>
      ) : null}
    </>
  );
}

function SlashCommandDetails({
  item,
  description,
  isDark,
  isSelected,
  onReachEnd,
}: {
  item: SlashCommandItem;
  description?: string;
  isDark: boolean;
  isSelected: boolean;
  onReachEnd?: () => void;
}) {
  const displayKind = slashCommandDisplayKind(item);
  useEffect(() => {
    if (isSelected) onReachEnd?.();
  }, [isSelected, onReachEnd]);
  return (
    <div className="flex items-center justify-between gap-3">
      <div className="min-w-0">
        <div className="truncate font-medium">{item.command}</div>
        {description ? (
          <div
            className={classNames(
              "truncate text-xs",
              isSelected
                ? isDark
                  ? "text-slate-200"
                  : "text-slate-600"
                : isDark
                  ? "text-slate-400"
                  : "text-gray-500",
            )}
            data-lcd-hint
          >
            {description}
          </div>
        ) : null}
      </div>
      <span
        className={classNames(
          "flex-shrink-0 rounded-md px-2 py-0.5 text-xs uppercase tracking-wide",
          isSelected
            ? isDark
              ? "bg-white/12 text-slate-100"
              : "bg-white text-slate-700 shadow-sm"
            : displayKind === "command"
              ? isDark
                ? "bg-sky-400/12 text-sky-200"
                : "bg-sky-50 text-sky-700"
              : displayKind === "skill"
                ? isDark
                  ? "bg-emerald-400/12 text-emerald-200"
                  : "bg-emerald-50 text-emerald-700"
                : isDark
                  ? "bg-white/8 text-slate-400"
                  : "bg-black/5 text-gray-500",
        )}
        data-lcd-tag
      >
        {displayKind}
      </span>
    </div>
  );
}
