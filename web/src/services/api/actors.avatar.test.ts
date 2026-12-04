// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vite-plus/test";
import { addActor, fetchActors, setActorAvatarBadge } from "./actors";

import { setAuthToken } from "./base";

afterEach(() => {
  vi.unstubAllGlobals();
  setAuthToken("");
});

it("projects avatar_badge, sends PUT JSON for badges, and forwards avatar_badge on addActor", async () => {
  const badgeActor = {
    id: "fe",
    avatar_asset_path: "",
    avatar_badge: { text: "Fe", color: "amber" },
  };
  const fetch = vi
    .fn()
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, result: { actors: [badgeActor] } })),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, result: { actor: badgeActor } })),
    )
    .mockResolvedValueOnce(
      new Response(JSON.stringify({ ok: true, result: { actor: badgeActor } })),
    );
  vi.stubGlobal("fetch", fetch);

  const listed = await fetchActors("g_1", false, { noCache: true });
  expect(listed.ok).toBe(true);
  if (!listed.ok) return;
  expect(listed.result.actors[0].avatar_badge).toEqual({ text: "Fe", color: "amber" });
  expect(listed.result.actors[0].avatar_url).toBeUndefined();
  expect(listed.result.actors[0].has_custom_avatar).toBe(true);

  await setActorAvatarBadge("g_1", "fe", { initials: "Fe", color: "amber" });
  expect(fetch.mock.calls[1][0]).toBe("/api/v1/groups/g_1/actors/fe/avatar");
  expect(fetch.mock.calls[1][1]?.method).toBe("PUT");
  expect(JSON.parse(String(fetch.mock.calls[1][1]?.body))).toEqual({
    initials: "Fe",
    color: "amber",
  });

  await addActor("g_1", "fe", "peer", "claude", "", undefined, {
    avatarBadge: { text: "Fe", color: "amber" },
  });
  expect(JSON.parse(String(fetch.mock.calls[2][1]?.body)).avatar_badge).toEqual({
    text: "Fe",
    color: "amber",
  });
});
