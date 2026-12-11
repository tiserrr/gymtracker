// The small line in the corner of the workout field that says whether logged sets have reached
// the server (spec §9.3: "the user can see when something hasn't synced yet").
//
// It also says when a change could not even be saved on the phone (storage full or blocked).
// It stays empty while all is well, including the moment a set is on its way, so it does not
// flicker after every "Set done". It speaks only when sets are actually waiting: offline, or the
// last attempt failed. The live region is always in the page, so screen readers hear changes
// (politely) without the badge taking focus.
import { useSyncExternalStore } from "react";
import { useTranslation } from "react-i18next";

import { type SyncStatus, syncer } from "./sync";
import { useOnline } from "./useOnline";

export function useSyncStatus(): SyncStatus {
  return useSyncExternalStore(syncer.subscribe, syncer.status);
}

export function SyncBadgeView({ status, online }: { status: SyncStatus; online: boolean }) {
  const { t } = useTranslation();
  const parts: string[] = [];
  if (status.unsaved) parts.push(t("sync.unsaved"));
  if (!online) parts.push(t("sync.offline"));
  if (status.pending > 0 && (status.stalled || !online)) parts.push(t("sync.waiting"));
  if (status.failed > 0) parts.push(t("sync.failed"));
  return (
    <p className={parts.length > 0 ? "sync-badge" : "sync-badge sync-badge--quiet"} role="status">
      {parts.join(" · ")}
    </p>
  );
}

export function SyncBadge() {
  return <SyncBadgeView status={useSyncStatus()} online={useOnline()} />;
}
