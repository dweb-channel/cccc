import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Button } from "../../components/ui/button";

export function ConnectAddressNotice({
  name,
  failed,
  onCheck,
}: {
  name: string;
  failed: boolean;
  onCheck: () => Promise<void>;
}) {
  const { t } = useTranslation(["layout", "settings"]);
  const [check, setCheck] = useState<"idle" | "checking" | "checked">("idle");
  return (
    <section className="flex flex-1 items-center justify-center overflow-y-auto p-6 text-center">
      <div className="w-full max-w-md space-y-3">
        <h2 className="text-base font-semibold text-[var(--color-text-primary)]">
          {t("connect.noRemoteAccess")}
        </h2>
        <p className="break-words text-sm leading-relaxed text-[var(--color-text-secondary)]">
          {t("connect.addressSetupHint", { name })}
        </p>
        <p className="text-sm font-medium text-[var(--color-text-primary)]">
          {[t("settings"), t("settings:navigation.global"), t("settings:tabs.webAccess")].join(
            " → ",
          )}
        </p>
        <ul className="mx-auto w-fit list-disc space-y-1 ps-5 text-start text-sm leading-relaxed text-[var(--color-text-secondary)]">
          <li>{t("connect.managedAddressHint", { route: t("settings:webAccess.reach.title") })}</li>
          <li>
            {t("connect.customAddressHint", {
              route: [
                t("settings:webAccess.goals.public.title"),
                t("settings:webAccess.webPublicUrlLabel"),
              ].join(" → "),
            })}
          </li>
        </ul>
        <Button
          variant="secondary"
          disabled={check === "checking"}
          onClick={async () => {
            setCheck("checking");
            await onCheck();
            setCheck("checked");
          }}
        >
          {t(check === "checking" ? "connect.checkingAddress" : "connect.checkAddress")}
        </Button>
        <p role="status" className="text-xs text-[var(--color-text-secondary)]">
          {t(
            failed
              ? "connect.refreshFailed"
              : check === "checked"
                ? "connect.addressStillMissing"
                : "connect.addressAutoOpen",
          )}
        </p>
      </div>
    </section>
  );
}
