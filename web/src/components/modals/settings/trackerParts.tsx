import type { ReactNode } from "react";
import { primaryButtonClass, secondaryButtonClass } from "./types";

export function StatusBadge({ configured, label }: { configured: boolean; label: string }) {
  return (
    <span
      className={
        configured
          ? "inline-flex items-center gap-1.5 rounded-full border border-emerald-200 bg-emerald-50 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:border-emerald-500/30 dark:bg-emerald-500/15 dark:text-emerald-300"
          : "inline-flex items-center gap-1.5 rounded-full border border-[var(--glass-border-subtle)] bg-[var(--color-bg-tertiary)] px-2 py-0.5 text-xs font-medium text-[var(--color-text-secondary)]"
      }
    >
      <span className="h-1.5 w-1.5 rounded-full bg-current" aria-hidden="true" />
      {label}
    </span>
  );
}

export function MonoChip({ children }: { children: string }) {
  return (
    <span className="rounded-md border border-[var(--glass-border-subtle)] bg-[var(--color-bg-tertiary)] px-1.5 py-0.5 font-mono text-xs text-[var(--color-text-primary)]">
      {children}
    </span>
  );
}

/** 议题来源共用的概览行骨架，消除 GitHub 与 Jira 卡片头的重复布局。 */
export function TrackerSourceHeader({
  icon,
  title,
  configured,
  statusLabel,
  badgeExtra,
  summary,
  expanded,
  actionLabel,
  busy,
  onToggle,
}: {
  icon: ReactNode;
  title: string;
  configured: boolean;
  statusLabel: string;
  badgeExtra?: ReactNode;
  summary: ReactNode;
  expanded: boolean;
  actionLabel: string;
  busy: boolean;
  onToggle: () => void;
}) {
  return (
    <div
      className={
        expanded
          ? "flex flex-col gap-3 bg-[var(--color-bg-secondary)] px-4 py-4 @min-[600px]/settings:flex-row @min-[600px]/settings:items-start @min-[600px]/settings:justify-between @min-[600px]/settings:px-5"
          : "flex flex-col gap-3 px-4 py-4 @min-[600px]/settings:flex-row @min-[600px]/settings:items-start @min-[600px]/settings:justify-between @min-[600px]/settings:px-5"
      }
    >
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-[10px] border border-[var(--glass-border-subtle)] bg-[var(--color-bg-secondary)] text-[var(--color-text-primary)]">
          {icon}
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-semibold text-[var(--color-text-primary)]">{title}</span>
            <StatusBadge configured={configured} label={statusLabel} />
            {badgeExtra}
          </div>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13px] leading-5 text-[var(--color-text-secondary)] [overflow-wrap:anywhere]">
            {summary}
          </div>
        </div>
      </div>
      <div className="flex shrink-0 pl-12 @min-[600px]/settings:pl-0">
        <button
          type="button"
          disabled={busy}
          className={
            expanded || configured
              ? `${secondaryButtonClass("sm")} w-full @min-[600px]/settings:w-auto`
              : `${primaryButtonClass()} h-9 w-full px-3 text-[13px] @min-[600px]/settings:w-auto`
          }
          aria-expanded={expanded}
          onClick={onToggle}
        >
          {actionLabel}
        </button>
      </div>
    </div>
  );
}
