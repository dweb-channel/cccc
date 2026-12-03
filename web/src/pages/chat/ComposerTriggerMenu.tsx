import {
  createTriggerMenuController,
  TriggerMenu,
  type TriggerDefinition,
} from "@ui-sdk/react/trigger-menu";
import { useEffect, useMemo, type ReactNode, type RefObject } from "react";
import type { SlashCommandItem } from "../../utils/slashCommands";
import type { ComposerMentionSuggestion } from "./chatMentionSuggestions";
import { composerSuggestionKey } from "./composerSuggestionKey";
import { findComposerMentionAtCaret } from "./composerMentionInput";

export function ComposerTriggerMenu({
  mentions,
  commands,
  open,
  loading,
  fieldRef,
  text,
  onDismiss,
  onMention,
  onCommand,
  children,
}: {
  mentions: ComposerMentionSuggestion[];
  commands: SlashCommandItem[];
  open: boolean;
  loading: boolean;
  fieldRef: RefObject<HTMLTextAreaElement | null>;
  text: string;
  onDismiss: () => void;
  onMention: (item: ComposerMentionSuggestion) => void;
  onCommand: (item: SlashCommandItem) => void;
  children: ReactNode;
}) {
  const controller = useMemo(createTriggerMenuController, []);
  useEffect(() => {
    // A restored draft or late catalogue may already have a valid trigger at the caret.
    const field = fieldRef.current;
    if (
      !open ||
      controller.getMatch() ||
      !field ||
      field !== field.ownerDocument.activeElement ||
      field.value !== text ||
      field.selectionStart !== field.selectionEnd
    )
      return;
    const caret = field.selectionStart;
    const mention = findComposerMentionAtCaret(text, caret);
    const trigger = mention ? text[mention.start] : /^\/\S*$/.test(text.slice(0, caret)) ? "/" : "";
    if (trigger) void controller.open({ trigger });
  }, [controller, fieldRef, open, text]);
  const triggers = useMemo<TriggerDefinition[]>(() => {
    const contacts = mentions.filter((item) => item.kind === "agent");
    const groups = mentions.filter((item) => item.kind !== "agent");
    const data = (item: ComposerMentionSuggestion | SlashCommandItem) => ({
      value: composerSuggestionKey(item),
      label: "command" in item ? item.command : item.label,
    });
    // CCCC resolves destinations and catalogues; the popup navigates the resulting choices.
    const rules = { filter: false, pattern: /\S/u, maxLength: Number.MAX_SAFE_INTEGER } as const;
    return [
      { char: "@", boundary: "anywhere", items: contacts.map(data), ...rules },
      { char: "#", boundary: "anywhere", items: groups.map(data), ...rules },
      { char: "/", boundary: "start", items: commands.map(data), ...rules },
    ];
  }, [mentions, commands]);
  return (
    <TriggerMenu
      controller={controller}
      container={fieldRef.current?.parentElement}
      triggers={triggers}
      open={open}
      status={loading ? "loading" : undefined}
      onSelect={(key, details) => {
        details.preventDefault();
        if (details.trigger === "/") {
          const command = commands.find((item) => composerSuggestionKey(item) === key);
          if (command) onCommand(command);
        } else {
          const mention = mentions.find((item) => composerSuggestionKey(item) === key);
          if (mention) onMention(mention);
        }
      }}
      onOpenChange={(next, details) => {
        if (
          !next &&
          ["escape-key", "outside-press", "focus-out", "window-blur"].includes(details.reason)
        )
          onDismiss();
      }}
    >
      {children}
    </TriggerMenu>
  );
}
