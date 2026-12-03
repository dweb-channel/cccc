import { useId, useState } from "react";
import { useTranslation } from "react-i18next";
import {
  LocalSessionOrigin,
  LocalSessionStatus,
} from "../../../features/localSessions/LocalSessionOrigin";
import { LocalSessionsHelp } from "../../../features/localSessions/LocalSessionsHelp";
import { LocalSourceActions } from "../../../features/localSessions/LocalSourceActions";
import { LocalSourceDiagnostic } from "../../../features/localSessions/LocalSourceDiagnostic";
import { LocalSourceManagement } from "../../../features/localSessions/LocalSourceManagement";
import { SessionNodesPanel } from "../../../features/localSessions/SessionNodesPanel";
import { useLocalSessionSources } from "../../../features/localSessions/useLocalSessionSources";
import { useLocalSourceControls } from "../../../features/localSessions/useLocalSourceControls";
import { UnderlineTabs } from "../../ui/underline-tabs";
import { SettingsPage, SettingsRow } from "./SettingsKit";

type SessionAccessView = "local" | "computers";

/**
 * Instance-wide management of which running sessions may join groups. Joining itself happens in a
 * group's Add Agent; this page only manages this computer's sources and the paired computers.
 */
export function SessionAccessTab({ isActive }: { isActive: boolean }) {
  const { t } = useTranslation("layout");
  const tabBase = useId();
  const [view, setView] = useState<SessionAccessView>("local");
  const directory = useLocalSessionSources({ active: isActive, includeDeviceSources: false });
  const management = useLocalSourceControls(directory);
  const busy = management.busy;
  const tabs: Array<{ id: SessionAccessView; label: string }> = [
    { id: "local", label: t("sessionAccess.thisComputer") },
    { id: "computers", label: t("sessionAccess.otherComputers") },
  ];
  return (
    <SettingsPage title={t("settings:tabs.sessionAccess")} description={t("sessionAccess.intro")}>
      <UnderlineTabs
        idBase={tabBase}
        ariaLabel={t("settings:tabs.sessionAccess")}
        activeId={view}
        tabs={tabs}
        onChange={(id) => setView(id as SessionAccessView)}
      />
      <section
        role="tabpanel"
        id={`${tabBase}-panel-local`}
        aria-labelledby={`${tabBase}-tab-local`}
        hidden={view !== "local"}
        className="min-w-0 space-y-4"
      >
        <h3
          id="session-access-local"
          tabIndex={-1}
          data-source-control-return
          className="sr-only focus:outline-none"
        >
          {t("sessionAccess.thisComputer")}
        </h3>
        {directory.loading && !directory.sources.length ? (
          <p role="status" className="text-sm text-[var(--color-text-secondary)]">
            {t("common:loading")}
          </p>
        ) : directory.error ? (
          <p role="alert" className="break-words text-sm text-[var(--color-accent-danger)]">
            {directory.error}
          </p>
        ) : directory.sources.length ? (
          <ul className="divide-y divide-[var(--glass-border-subtle)] border-y border-[var(--glass-border-subtle)]">
            {directory.sources.map((source) => (
              <li key={source.source_id} className="[&>[data-settings-row]]:px-0">
                <SettingsRow
                  label={
                    <span className="flex min-w-0 flex-wrap items-center gap-x-2">
                      {source.title}
                      {!source.connected && <LocalSessionStatus connected={false} />}
                    </span>
                  }
                  help={<LocalSessionOrigin source={source} />}
                >
                  <div className="flex w-full min-w-0 flex-wrap items-start gap-2">
                    <LocalSourceDiagnostic
                      state={directory.source_states?.[source.source_id]}
                      supported={!!directory.capabilities?.source_diagnostics}
                    />
                    <div className="ml-auto min-w-0">
                      <LocalSourceActions
                        source={source}
                        directory={directory}
                        management={management}
                        busy={busy}
                      />
                    </div>
                  </div>
                </SettingsRow>
              </li>
            ))}
          </ul>
        ) : (
          <p role="status" className="text-sm text-[var(--color-text-secondary)]">
            {t("sessionAccess.noLocalSessions")}
          </p>
        )}
        <LocalSourceManagement directory={directory} management={management} busy={busy} />
        <div className="rounded-xl border border-[var(--glass-border-subtle)] bg-[var(--glass-tab-bg)]/40 px-4 py-2">
          <LocalSessionsHelp onRefreshSessions={() => void directory.reload()} />
        </div>
      </section>
      <section
        role="tabpanel"
        id={`${tabBase}-panel-computers`}
        aria-labelledby={`${tabBase}-tab-computers`}
        hidden={view !== "computers"}
        className="min-w-0 space-y-3"
      >
        <h3 id="session-access-computers" className="sr-only">
          {t("sessionAccess.otherComputers")}
        </h3>
        <SessionNodesPanel mode="settings" active={isActive && view === "computers"} />
      </section>
    </SettingsPage>
  );
}
