import { describe, expect, it } from "vite-plus/test";
import { emptyActorSecretChanges } from "./actorSecretManagerModel";
import { deepSeekSettingsError, normalizeDeepSeekSettings } from "./deepseekSettingsModel";

describe("DeepSeek connection settings", () => {
  it("keeps a saved value when a field holds only spaces", () => {
    const changes = {
      ...emptyActorSecretChanges(),
      setVars: { DEEPSEEK_API_KEY: "  \n", DEEPSEEK_MODEL: " ", DEEPSEEK_BASE_URL: "/" },
    };
    expect(normalizeDeepSeekSettings(changes).setVars).toEqual({});
  });

  it("rejects addresses with credentials, queries, fragments or other schemes", () => {
    for (const address of [
      "https://user:secret@gateway.example/v1",
      "https://gateway.example/v1?key=fixture",
      "https://gateway.example/v1#fragment",
      "ftp://gateway.example/v1",
      "gateway.example/v1",
    ]) {
      expect(deepSeekSettingsError({ DEEPSEEK_BASE_URL: address }), address).toBe("hostInvalid");
    }
    expect(deepSeekSettingsError({ DEEPSEEK_BASE_URL: "http://127.0.0.1:8080/v1" })).toBe("");
    expect(deepSeekSettingsError({ DEEPSEEK_BASE_URL: "https://api.deepseek.com" })).toBe("");
  });

  it("rejects model IDs with whitespace or over 256 characters", () => {
    expect(deepSeekSettingsError({ DEEPSEEK_MODEL: "deepseek flash" })).toBe("modelInvalid");
    expect(deepSeekSettingsError({ DEEPSEEK_MODEL: "m".repeat(257) })).toBe("modelInvalid");
    expect(deepSeekSettingsError({ DEEPSEEK_MODEL: "deepseek-v4-pro" })).toBe("");
    expect(deepSeekSettingsError({})).toBe("");
  });
});
