// Taking access back (agent-permissions-phone, agent-disconnect-*): fewer permissions, which counts
// from the agent's next call, or all of it. The server sees to it that nothing is ever given here;
// the switches only say so.
import { useMutation } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useTranslation } from "react-i18next";

import { type Connection, disconnectAgent, outdateAgents, reducePermissions } from "../../api/agents";
import { ApiErrorClass, isNetworkError } from "../../api/client";
import { Button } from "../../components/Button";
import { Dialog, WIDE } from "../../components/Dialog";
import { Sheet } from "../../components/Sheet";
import { Switch } from "../../components/Switch";
import { showNotice } from "../../lib/notices";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { type Permission, permissionHint, PERMISSIONS, turned, withWords } from "../connect/permissions";

const EVERY = Object.keys(PERMISSIONS) as Permission[];

interface PermissionsSheetProps {
  agent: Connection;
  name: string;
  /** The person keeps pain scores, so reading shows them too. */
  pain: boolean;
  onClose: () => void;
}

export function PermissionsSheet({ agent, name, pain, onClose }: PermissionsSheetProps) {
  const { t } = useTranslation();
  const id = useId();
  const has = withWords(agent.scopes);
  const [chosen, setChosen] = useState<Permission[]>(has);
  // Taken away in another tab while this is open: off here too.
  const on = chosen.filter((permission) => has.includes(permission));
  const none = on.length === 0;

  const saving = useMutation({
    mutationFn: () => reducePermissions(agent.id, on),
    onSuccess: () => {
      onClose();
      showNotice({ message: t("agents.permissions.saved") });
    },
    onError: (error) => {
      // Disconnected meanwhile: the page then says so in this sheet's place.
      if (error instanceof ApiErrorClass && error.status === 404) void outdateAgents();
    },
  });
  const close = () => {
    if (!saving.isPending) onClose();
  };
  const save = () => (on.length === has.length ? onClose() : saving.mutate());

  return (
    <Sheet title={t("agents.permissions.title", { name })} cancel largeTitle onClose={close}>
      <div className="agents__switches">
        {EVERY.map((permission) => (
          <Switch
            key={permission}
            label={t(`connect.${PERMISSIONS[permission]}.label`)}
            hint={permissionHint(t, permission, { offered: has, on, pain })}
            checked={on.includes(permission)}
            disabled={!has.includes(permission) || saving.isPending}
            onChange={(to) => setChosen(turned(has, on, permission, to))}
          />
        ))}
      </div>
      <p id={`${id}-note`} role="status" className="agents__quiet agents__warning">
        {t(none ? "agents.permissions.none" : "agents.permissions.warning", { name })}
      </p>
      {saving.isError && (
        <p role="alert" className="agents__problem">
          {t(isNetworkError(saving.error) ? "agents.permissions.failed_offline" : "agents.permissions.failed")}
        </p>
      )}
      <Button
        variant="primary"
        block
        disabled={none}
        aria-describedby={`${id}-note`}
        busy={saving.isPending}
        onClick={save}
      >
        {t("agents.permissions.save")}
      </Button>
    </Sheet>
  );
}

interface DisconnectProps {
  id: string;
  name: string;
  onClose: () => void;
  onDone: () => Promise<void>;
}

/** Cancel comes first and has the focus, and Escape means Cancel. */
export function Disconnect({ id, name, onClose, onDone }: DisconnectProps) {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const removal = useMutation({ mutationFn: () => disconnectAgent(id), onSuccess: onDone });
  const cancel = () => {
    if (!removal.isPending) onClose();
  };
  const title = t("agents.disconnect.title", { name });
  const question = (
    <>
      <p className="agents__quiet agents__stays">{t("agents.disconnect.body", { name })}</p>
      {removal.isError && (
        <p role="alert" className="agents__problem">
          {t(isNetworkError(removal.error) ? "agents.disconnect.failed_offline" : "agents.disconnect.failed", {
            name,
          })}
        </p>
      )}
      <div className="agents__answer">
        {wide && (
          <Button block onClick={cancel}>
            {t("controls.cancel")}
          </Button>
        )}
        <Button variant="danger" block busy={removal.isPending} onClick={() => removal.mutate()}>
          {t("agents.disconnect.button")}
        </Button>
      </div>
    </>
  );
  if (!wide)
    return (
      <Sheet role="alertdialog" title={title} cancel largeTitle onClose={cancel}>
        {question}
      </Sheet>
    );
  return (
    <Dialog role="alertdialog" labelledBy="disconnect-title" onClose={cancel}>
      <h2 id="disconnect-title" className="agents__name t-1">
        {title}
      </h2>
      {question}
    </Dialog>
  );
}
