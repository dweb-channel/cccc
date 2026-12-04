import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  apiJson,
  apiForm,
  filenameFromContentDisposition,
  isAuthRequiredErrorCode,
  normalizePresentationBrowserSurfaceState,
  onAuthRequired,
  removeAuthTokenFromUrl,
  refreshAuthTokenInUrl,
  setAuthToken,
} from "./base";

describe("apiJson", () => {
  afterEach(() => {
    onAuthRequired(() => undefined);
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("recognizes the supported authentication error codes", () => {
    expect(isAuthRequiredErrorCode("unauthorized")).toBe(true);
    expect(isAuthRequiredErrorCode("auth_required")).toBe(true);
    expect(isAuthRequiredErrorCode("permission_denied")).toBe(false);
    expect(isAuthRequiredErrorCode("admin_required")).toBe(false);
  });

  it("preserves the transport status and maps each public error response shape", async () => {
    const responses = [
      [502, "<html>Bad Gateway</html>", "HTTP_ERROR"],
      [503, "", "EMPTY_RESPONSE"],
      [504, JSON.stringify({ message: "Gateway Timeout" }), "PARSE_ERROR"],
      [
        503,
        JSON.stringify({ ok: false, error: { code: "upstream_unavailable", message: "busy" } }),
        "upstream_unavailable",
      ],
      [
        403,
        JSON.stringify({ ok: false, error: { code: "connect_frame_expired", message: "denied" } }),
        "connect_frame_expired",
      ],
    ] as const;
    vi.stubGlobal("window", { location: { search: "" } });
    const fetch = vi.spyOn(globalThis, "fetch");
    for (const [status, body, code] of responses) {
      fetch.mockResolvedValueOnce(new Response(body, { status }));
      const result = await apiJson("/api/v1/connect/frame?frame_id=fixture");
      expect(result, `${status} / ${code}`).toMatchObject({
        ok: false,
        error: { code, httpStatus: status },
      });
    }
  });

  it("reports non-JSON HTTP failures as HTTP errors instead of parse errors", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html><head><title>504 Gateway Time-out</title></head></html>", {
        status: 504,
        statusText: "Gateway Time-out",
        headers: { "content-type": "text/html" },
      }),
    );

    const resp = await apiJson("/api/v1/groups/g1/send", { method: "POST" });

    expect(resp.ok).toBe(false);
    expect(resp.ok ? "" : resp.error.code).toBe("HTTP_ERROR");
    expect(resp.ok ? "" : resp.error.message).toContain("504 Gateway Time-out");
  });
});

describe("apiForm", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("reports an interrupted response body as an unknown network result", async () => {
    vi.stubGlobal("window", { location: { search: "" } });
    const response = new Response("partial");
    vi.spyOn(response, "text").mockRejectedValue(new DOMException("Aborted", "AbortError"));
    vi.spyOn(globalThis, "fetch").mockResolvedValue(response);
    expect(await apiForm("/upload", new FormData())).toMatchObject({
      ok: false,
      error: { code: "NETWORK_ERROR" },
    });
  });
});

describe("normalizePresentationBrowserSurfaceState", () => {
  it("preserves projected display ownership for the browser status UI", () => {
    const state = normalizePresentationBrowserSurfaceState({
      active: true,
      state: "ready",
      metadata: { display: ":123", display_owned: true, display_owner: "cccc_xvfb", adopted: true },
    });

    expect(state.metadata).toEqual({
      display: ":123",
      display_owned: true,
      display_owner: "cccc_xvfb",
      adopted: true,
    });
  });
});

describe("authenticated URLs", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("never injects the owner token into a cross-origin URL", () => {
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:5555", href: "http://localhost:5555/ui/", search: "" },
    });
    vi.stubGlobal("sessionStorage", { setItem: vi.fn() });
    setAuthToken("current-token");

    expect(refreshAuthTokenInUrl("https://example.com/page")).toBe("https://example.com/page");
    expect(refreshAuthTokenInUrl("https://evil.example/page?token=1")).toBe(
      "https://evil.example/page?token=1",
    );
    expect(refreshAuthTokenInUrl("//evil.example/page?token=1")).toBe(
      "//evil.example/page?token=1",
    );
    expect(refreshAuthTokenInUrl("http://localhost:5556/page?token=1")).toBe(
      "http://localhost:5556/page?token=1",
    );
    expect(refreshAuthTokenInUrl("https://localhost:5555/page?token=1")).toBe(
      "https://localhost:5555/page?token=1",
    );
  });

  it("strips stale query tokens from same-origin presentation URLs", () => {
    vi.stubGlobal("window", {
      location: { origin: "http://localhost:5555", href: "http://localhost:5555/ui/", search: "" },
    });
    vi.stubGlobal("sessionStorage", { setItem: vi.fn() });
    setAuthToken("current-token");

    expect(refreshAuthTokenInUrl("/preview?token=expired&view=1")).toBe("/preview?view=1");
    expect(refreshAuthTokenInUrl("http://localhost:5555/preview?token=expired")).toBe(
      "http://localhost:5555/preview",
    );
  });

  it("removes the consumed token from browser history without dropping other URL state", () => {
    const replaceState = vi.fn();
    vi.stubGlobal("window", {
      location: { href: "https://d-1.cccc.foo/ui/?token=acc_secret&view=group#actor" },
      history: { state: { preserved: true }, replaceState },
    });

    removeAuthTokenFromUrl();

    expect(replaceState).toHaveBeenCalledWith({ preserved: true }, "", "/ui/?view=group#actor");
  });
});

describe("filenameFromContentDisposition", () => {
  it("selects a decoded extended name, plain name or caller default in priority order", () => {
    const exportedGroup =
      'attachment; filename="cccc-group--______--g_0e88539bb583.zip"; ' +
      "filename*=UTF-8''cccc%2Dgroup%2D%2D%E5%AE%89%E5%8D%93%E6%96%B0%E8%AE%BE%E5%A4%87%2D%2Dg%5F0e88539bb583%2Ezip";
    const examples = [
      [exportedGroup, "fallback.zip", "cccc-group--安卓新设备--g_0e88539bb583.zip"],
      [
        "attachment; filename=\"__.txt\"; filename*=UTF-8''%E6%8A%A5%E5%91%8A.txt",
        "fallback.txt",
        "报告.txt",
      ],
      ["attachment; filename=\"notes.txt\"; filename*=UTF-8''%E4%", "fallback.txt", "notes.txt"],
      ['attachment; filename="notes.txt"', "fallback.txt", "notes.txt"],
      ["attachment", "fallback.txt", "fallback.txt"],
      ["", "fallback.txt", "fallback.txt"],
    ] as const;
    expect(
      examples.map(([header, fallback]) => [
        header,
        fallback,
        filenameFromContentDisposition(header, fallback),
      ]),
    ).toEqual(examples);
  });
});
