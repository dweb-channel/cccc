import { describe, expect, it } from "vite-plus/test";
import { resolveBrowserSpeechLanguage } from "./voiceBrowserSpeechSupport";

describe("Browser ASR recognition language", () => {
  it("resolves system languages, explicit locales, missing regions and invalid preferences", () => {
    const samples = [
      ["auto", "ja", "ja-JP"],
      ["auto", "en", "en-US"],
      ["auto", "zh", "zh-CN"],
      ["auto", "ko", "ko-KR"],
      ["auto", "fr", "fr-FR"],
      ["auto", "de", "de-DE"],
      ["auto", "es", "es-ES"],
      ["auto", "zh-Hant", "zh-Hant-TW"],
      ["auto", "zh-Hans", "zh-Hans-CN"],
      ["ja", "en-US", "ja-JP"],
      ["mixed", "ja", "ja-JP"],
      ["", "ja", "ja-JP"],
      ["auto", "", "en-US"],
      ["invalid_tag", "ja", "invalid_tag"],
      ...["en-GB", "en-AU", "zh-TW", "zh-HK", "pt-PT", "es-MX", "ja-JP"].map((locale) => [
        locale,
        "ja",
        locale,
      ]),
    ];
    expect(
      samples.map(([preference, system]) => [
        preference,
        system,
        resolveBrowserSpeechLanguage(preference, system),
      ]),
    ).toEqual(samples);
  });
});
