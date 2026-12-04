import { describe, expect, it } from "vite-plus/test";

import { projectMessageMode } from "./crossGroupRecipients";

describe("projectCrossGroupRecipients", () => {
  it("projects the remote delivery mode without changing local audit semantics", () => {
    expect(
      projectMessageMode({
        dst_group_id: "g-remote",
        dst_message_mode: "mail",
        message_mode: "send",
      }),
    ).toBe("mail");
    expect(projectMessageMode({ message_mode: "request_reply" })).toBe("request_reply");
  });
});
