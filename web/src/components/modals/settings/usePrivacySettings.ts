import { useCallback, useEffect, useRef, useState } from "react";
import { fetchPrivacy, updatePrivacy, type PrivacySettings } from "../../../services/api/privacy";

export function usePrivacySettings() {
  const [settings, setSettings] = useState<PrivacySettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const request = useRef<AbortController | null>(null);

  const refresh = useCallback(async () => {
    request.current?.abort();
    const controller = new AbortController();
    request.current = controller;
    setLoading(true);
    setError("");
    setSaved(false);
    const response = await fetchPrivacy(controller.signal);
    if (controller.signal.aborted) return;
    if (response.ok) setSettings(response.result);
    else setError(response.error.message);
    setLoading(false);
    request.current = null;
  }, []);

  useEffect(() => {
    void refresh();
    return () => {
      request.current?.abort();
    };
  }, [refresh]);

  const change = async (enabled: boolean) => {
    if (!settings || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError("");
    setSaved(false);
    const response = await updatePrivacy(enabled, controller.signal);
    if (controller.signal.aborted) return;
    if (response.ok) {
      setSettings(response.result);
      setSaved(true);
    } else setError(response.error.message);
    setBusy(false);
    request.current = null;
  };

  return { settings, loading, busy, error, saved, refresh, change };
}
