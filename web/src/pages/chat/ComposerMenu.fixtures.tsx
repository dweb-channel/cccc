import { ComposerSuggestionPopup } from "./ComposerSuggestionPopup";
import { useEffect, useState, type ReactNode } from "react";
import {
  createTriggerMenuController,
  TriggerMenu,
  TriggerMenuInput,
} from "@ui-sdk/react/trigger-menu";

export function OpenComposerMenu({ trigger, children }: { trigger: string; children: ReactNode }) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [controller] = useState(createTriggerMenuController);
  useEffect(() => {
    if (!container) return;
    container.querySelector("textarea")?.focus();
    void controller.open({ trigger });
  }, [container, controller, trigger]);
  return (
    <div ref={setContainer} data-test-anchor="">
      {container && (
        <TriggerMenu
          controller={controller}
          container={container}
          triggers={[{ char: trigger, filter: false }]}
        >
          <TriggerMenuInput defaultValue={trigger} aria-label="Message" />
          <ComposerSuggestionPopup active commands={trigger === "/"}>
            {children}
          </ComposerSuggestionPopup>
        </TriggerMenu>
      )}
    </div>
  );
}
