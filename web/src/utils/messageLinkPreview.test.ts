import { expect, it, vi } from "vite-plus/test";
import { messageLinkPreview } from "./messageLinkPreview";

vi.mock("../services/api/base", () => ({ withAuthToken: (url: string) => `${url}#signed` }));

const ORIGIN = "https://cccc.example";
const kindOf = (href: string) => messageLinkPreview(href, ORIGIN)?.kind ?? null;

it("previews media on any site, where the browser can show it without reading it", () => {
  expect(kindOf("https://example.test/a/photo.PNG?size=2")).toBe("image");
  expect(kindOf("https://example.test/clip.mp4#t=3")).toBe("video");
  expect(kindOf("https://example.test/voice.mp3")).toBe("audio");
});

it("leaves web pages and other addresses alone", () => {
  expect(kindOf("https://example.test/")).toBeNull();
  expect(kindOf("https://example.test/page.html")).toBeNull();
  expect(kindOf("https://example.test/issues/42")).toBeNull();
  expect(kindOf("mailto:someone@example.test")).toBeNull();
  expect(kindOf("javascript:alert(1)//x.png")).toBeNull();
  expect(kindOf("data:image/png;base64,AAAA")).toBeNull();
  expect(kindOf("http://[bad")).toBeNull();
});

it("reads HTML files only from the Group or an allowed raw-text host", () => {
  expect(kindOf(`${ORIGIN}/api/v1/groups/g1/blobs/hash?filename=report.html`)).toBe("html");
  expect(kindOf(`${ORIGIN}/api/v1/groups/g1/workspace/content?path=docs/report.htm`)).toBe("html");
  expect(kindOf("https://raw.githubusercontent.com/owner/repo/main/report.html")).toBe("html");
  expect(kindOf("https://example.test/report.html")).toBeNull();
  expect(kindOf(`${ORIGIN}/api/v1/groups/g1/settings?filename=report.html`)).toBeNull();
});
