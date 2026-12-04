import { describe, expect, it } from "vite-plus/test";

import { actorSupportsNewSession } from "../../src/components/AgentTab.model";

describe("AgentTab stopped terminal tail model", () => {
  it.each(["kimi", "auggie", "kiro", "hermes", "droid", "qoder", "vibe"])(
    "only offers managed reset for %s in ACP mode",
    (runtime) => {
      expect(actorSupportsNewSession(runtime, "acp")).toBe(true);
      expect(actorSupportsNewSession(runtime, "default")).toBe(false);
    },
  );
});
