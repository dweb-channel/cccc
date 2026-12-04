import { describe, expect, it } from "vite-plus/test";

import { actorSessionReplacement } from "./AgentTab.model";

describe("actorSessionReplacement", () => {
  const at = "2026-11-10T09:02:11.000000Z";

  it("keeps the reasons it has words for, in a fixed order", () => {
    expect(
      actorSessionReplacement({
        runtime_session_replaced_at: at,
        runtime_session_replaced_reasons: [
          "launch_identity",
          "cccc_cli",
          "added_later",
          "launch_path",
          "command",
        ],
      }),
    ).toEqual({ at, reasons: ["command", "launch_path", "cccc_cli", "launch_identity"] });
  });

  it("reports a replacement that names no changed setting", () => {
    expect(
      actorSessionReplacement({
        runtime_session_replaced_at: at,
        runtime_session_replaced_reasons: null,
      }),
    ).toEqual({ at, reasons: [] });
  });
});
