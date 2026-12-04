import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import { RuntimeCommandControl, RuntimeProfilePicker } from "./RuntimeProfileControls";
import type { ActorProfile } from "../../types";
import { actorProfileIdentityKey } from "../../utils/actorProfiles";

vi.mock("react-i18next", () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

describe("Runtime Profile surface summaries", () => {
  it("keeps Dots Profiles free of launch commands and independent Actor connection credentials", () => {
    const profile = {
      id: "dots",
      runtime: "chatgpt_dots",
      name: "Dot",
      command: "",
    } as ActorProfile;
    const html = renderToStaticMarkup(
      <RuntimeProfilePicker
        value={actorProfileIdentityKey(profile)}
        profiles={[profile]}
        busy={false}
        onChange={() => {}}
      />,
    );
    expect(html).toContain("ChatGPT Dots");
    expect(html).toContain("webModelProfileHint");
    expect(html).not.toContain(" · TUI");
    expect(
      renderToStaticMarkup(
        <RuntimeCommandControl
          runtime="chatgpt_dots"
          command=""
          defaultCommand=""
          useDefaultCommand
          onCommandChange={() => {}}
          onUseDefaultCommandChange={() => {}}
        />,
      ),
    ).toBe("");
  });
  it("identifies every saved runtime and mode in both the selector and its summary", () => {
    const surfaces = [
      ["kimi", "default", "Kimi Code · TUI"],
      ["kimi", "acp", "Kimi Code · ACP"],
      ["auggie", "default", "Auggie (Augment) · TUI"],
      ["auggie", "acp", "Auggie (Augment) · ACP"],
      ["pi", "default", "Pi · RPC"],
      ["deepseek", "default", "DeepSeek Harness · ACP"],
      ["kiro", "default", "Kiro CLI · TUI"],
      ["kiro", "acp", "Kiro CLI · ACP"],
      ["hermes", "default", "Hermes Agent · TUI"],
      ["hermes", "acp", "Hermes Agent · ACP"],
      ["droid", "default", "Droid · TUI"],
      ["droid", "acp", "Droid · ACP"],
    ] as const;
    const rendered = surfaces.map(([runtime, mode, label]) => {
      const profile = {
        id: "audit-profile",
        name: "Shared name",
        scope: "global",
        runtime,
        runtime_mode: mode,
        command: "",
      } as ActorProfile;
      const html = renderToStaticMarkup(
        <RuntimeProfilePicker
          value={actorProfileIdentityKey(profile)}
          profiles={[profile]}
          busy={false}
          onChange={() => {}}
          detailsLabel="Details"
        />,
      );
      return { label, occurrences: html.split(label).length - 1 };
    });
    expect(rendered).toEqual(surfaces.map(([, , label]) => ({ label, occurrences: 2 })));
  });
});
