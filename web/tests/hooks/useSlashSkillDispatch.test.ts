import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const apiMocks = vi.hoisted(() => ({
  sendMessage: vi.fn(),
  replyMessage: vi.fn(),
  dispatchSlashSkill: vi.fn(),
}));

vi.mock("../../src/services/api", () => apiMocks);

import { sendSlashSkillMessageRequest } from "../../src/hooks/useSlashSkillDispatch";

describe("sendSlashSkillMessageRequest", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("uses the hidden slash skill dispatch API when there is no reply target", async () => {
    apiMocks.dispatchSlashSkill.mockResolvedValueOnce({ ok: true, result: {} });

    await expect(
      sendSlashSkillMessageRequest({
        selectedGroupId: "g1",
        message: "开始执行",
        command: "/using-superpowers",
        capabilityId: "skill:agent_self_proposed:using-superpowers",
        toTokens: ["@all"],
        localId: "local-2",
        replyTarget: null,
      }),
    ).resolves.toEqual({ ok: true, result: {} });

    expect(apiMocks.dispatchSlashSkill).toHaveBeenCalledWith("g1", {
      taskText: "开始执行",
      command: "/using-superpowers",
      capabilityId: "skill:agent_self_proposed:using-superpowers",
      to: ["@all"],
      clientId: "local-2",
      replyTo: "",
      quoteText: "",
    });
    expect(apiMocks.sendMessage).not.toHaveBeenCalled();
    expect(apiMocks.replyMessage).not.toHaveBeenCalled();
  });
});
