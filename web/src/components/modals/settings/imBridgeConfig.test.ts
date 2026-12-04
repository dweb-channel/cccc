import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import * as api from "../../../services/api";
import {
  saveAndStartIMBridge,
  saveIMConfigDraft,
  type IMConfigSaveRequest,
} from "./imBridgeConfig";

vi.mock("../../../services/api", () => ({ setIMConfig: vi.fn(), startIMBridge: vi.fn() }));

describe("Mattermost configuration draft", () => {
  const draft: IMConfigSaveRequest = {
    groupId: "g_test",
    platform: "mattermost",
    botTokenEnv: "MATTERMOST_BOT_TOKEN",
    appTokenEnv: "",
    mattermostUrl: "https://mm.example.test/chat",
    feishuDomain: "",
    feishuAppId: "",
    feishuAppSecret: "",
    dingtalkAppKey: "",
    dingtalkAppSecret: "",
    dingtalkRobotCode: "",
    wecomBotId: "",
    wecomSecret: "",
    weixinAccountId: "",
  };

  beforeEach(() => vi.resetAllMocks());

  it("saves the site and token before starting the worker", async () => {
    vi.mocked(api.setIMConfig).mockResolvedValue({ ok: true, result: {} });
    vi.mocked(api.startIMBridge).mockResolvedValue({ ok: true, result: {} });
    await saveAndStartIMBridge(draft);

    expect(api.setIMConfig).toHaveBeenCalledWith(
      "g_test",
      "mattermost",
      "MATTERMOST_BOT_TOKEN",
      "",
      expect.objectContaining({ mattermost_url: draft.mattermostUrl }),
    );
    expect(api.startIMBridge).toHaveBeenCalledWith("g_test");
    expect(vi.mocked(api.setIMConfig).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(api.startIMBridge).mock.invocationCallOrder[0],
    );

    vi.mocked(api.setIMConfig).mockClear();
    vi.mocked(api.startIMBridge).mockClear();
    const wecomDraft: IMConfigSaveRequest = {
      ...draft,
      groupId: "g_wecom",
      platform: "wecom",
      botTokenEnv: "",
      mattermostUrl: "",
      wecomBotId: "bot-id-1",
      wecomSecret: "sec-1",
    };
    await saveIMConfigDraft(wecomDraft);
    expect(api.setIMConfig).toHaveBeenCalledWith(
      "g_wecom",
      "wecom",
      "",
      "",
      expect.objectContaining({ wecom_bot_id: "bot-id-1", wecom_secret: "sec-1" }),
    );
    await saveAndStartIMBridge(wecomDraft);
    expect(api.setIMConfig).toHaveBeenCalledTimes(2);
    expect(api.startIMBridge).toHaveBeenCalledWith("g_wecom");
    expect(vi.mocked(api.setIMConfig).mock.invocationCallOrder.at(-1)!).toBeLessThan(
      vi.mocked(api.startIMBridge).mock.invocationCallOrder[0],
    );
  });

  it("does not start when configuration validation fails", async () => {
    const failure = { ok: false as const, error: { code: "invalid", message: "invalid site" } };
    vi.mocked(api.setIMConfig).mockResolvedValue(failure);
    expect(await saveAndStartIMBridge(draft)).toEqual(failure);
    expect(api.startIMBridge).not.toHaveBeenCalled();
  });
});
