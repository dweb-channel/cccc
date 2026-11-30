import { apiJson, type ApiResponse } from "./base";

export interface PrivacySettings {
  antigravity_hooks: boolean;
}

function parsed(
  response: ApiResponse<{ privacy?: Partial<PrivacySettings> }>,
): ApiResponse<PrivacySettings> {
  if (!response.ok) return response;
  const settings = response.result?.privacy;
  return typeof settings?.antigravity_hooks === "boolean"
    ? { ok: true, result: { antigravity_hooks: settings.antigravity_hooks } }
    : {
        ok: false,
        error: { code: "invalid_response", message: "Invalid privacy settings response" },
      };
}

export async function fetchPrivacy(signal?: AbortSignal) {
  return parsed(
    await apiJson<{ privacy?: Partial<PrivacySettings> }>("/api/v1/privacy", { signal }),
  );
}
export async function updatePrivacy(antigravity_hooks: boolean, signal?: AbortSignal) {
  return parsed(
    await apiJson<{ privacy?: Partial<PrivacySettings> }>("/api/v1/privacy", {
      method: "PUT",
      body: JSON.stringify({ antigravity_hooks }),
      signal,
    }),
  );
}
