import type { ReactNode } from "react";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  type SelectContentProps,
} from "@ui-sdk/react/select";
import { ChevronDownIcon } from "../Icons";
import { cn } from "@/lib/utils";

export type SelectMenuOption<Value extends string | number> = { value: Value; label: string };
type DataAttributes = Record<`data-${string}`, string | number | undefined>;

export function SelectMenu<Value extends string | number>({
  value,
  options,
  onChange,
  ariaLabel,
  disabled = false,
  placeholder,
  align = "end",
  className,
  contentClassName,
  triggerProps,
  contentProps,
  trigger: triggerContent,
  title,
  note,
}: {
  value: Value;
  options: SelectMenuOption<Value>[];
  onChange: (value: Value) => void;
  ariaLabel: string;
  disabled?: boolean;
  /** Shown while `value` matches no option, e.g. before a list has loaded. */
  placeholder?: ReactNode;
  align?: SelectContentProps["align"];
  className?: string;
  contentClassName?: string;
  /** Extra hooks for the trigger, such as the data attributes end-to-end tests select on. */
  triggerProps?: DataAttributes;
  contentProps?: DataAttributes;
  /** Replaces the selected label and chevron in the trigger, e.g. with an icon. */
  trigger?: ReactNode;
  title?: string;
  /** A line above the options, such as why the current choice cannot fully apply. */
  note?: ReactNode;
}) {
  const selected = options.find((option) => option.value === value);
  return (
    <Select<Value>
      items={options}
      value={value}
      disabled={disabled}
      modal={false}
      onValueChange={(next) => {
        if (next !== null) onChange(next);
      }}
    >
      <SelectTrigger
        {...triggerProps}
        data-value={value}
        aria-label={ariaLabel}
        title={title}
        className={cn(
          "flex h-auto min-h-[44px] pointer-fine:min-h-9 min-w-0 items-center justify-between gap-2 rounded-lg border border-[var(--color-border-secondary)] bg-[var(--color-bg-primary)] px-3 text-sm text-[var(--color-text-primary)] after:hidden focus-visible:outline-2 focus-visible:outline-offset-2 disabled:opacity-50",
          className,
        )}
      >
        {triggerContent ?? (
          <>
            <span className="truncate">{selected ? selected.label : placeholder}</span>
            <ChevronDownIcon size={14} className="shrink-0" aria-hidden="true" />
          </>
        )}
      </SelectTrigger>
      <SelectContent
        {...contentProps}
        aria-label={ariaLabel}
        align={align}
        sideOffset={4}
        collisionPadding={12}
        className={cn(
          "z-[1000] max-w-[calc(100vw-24px)] max-h-[min(18rem,var(--available-height))] overflow-y-auto overscroll-contain rounded-lg border border-[var(--glass-border-subtle)] bg-[var(--color-bg-primary)] p-1 text-[var(--color-text-primary)] shadow-2xl",
          contentClassName,
        )}
      >
        {note && <p className="px-3 pb-1 pt-2 text-xs text-[var(--color-text-tertiary)]">{note}</p>}
        {options.map((option) => (
          <SelectItem
            key={option.value}
            value={option.value}
            label={option.label}
            data-value={option.value}
            className="flex min-h-[44px] w-full items-center justify-between gap-2 rounded-md px-3 text-start text-sm text-[var(--color-text-primary)] data-highlighted:bg-[var(--glass-tab-bg)] focus-visible:outline-2"
          >
            <span className="truncate">{option.label}</span>
            {option.value === value && <span aria-hidden="true">✓</span>}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}
