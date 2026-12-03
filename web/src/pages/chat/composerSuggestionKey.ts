import type { SlashCommandItem } from "../../utils/slashCommands";
import type { ComposerMentionSuggestion } from "./chatMentionSuggestions";

export function composerSuggestionKey(item: ComposerMentionSuggestion | SlashCommandItem): string {
  return "command" in item
    ? `${item.sourceType}:${item.command}`
    : JSON.stringify([item.kind, item.remote?.instance_id, item.value]);
}
