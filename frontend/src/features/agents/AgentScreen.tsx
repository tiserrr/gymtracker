// One connected agent (agent-*): what it may do, what it did, and the two ways to take access
// back: fewer permissions, or none (AccessSheets.tsx).
import { useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { type ReactNode, useState } from "react";
import { useTranslation } from "react-i18next";

import { type Connection, connectionsQuery, forgetAgent, outdateAgents } from "../../api/agents";
import { meQuery } from "../../api/queries";
import { Button } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { showNotice } from "../../lib/notices";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { permissionHint, PERMISSIONS, withWords } from "../connect/permissions";
import { Page } from "../placeholders/Page";
import { PastWorkouts } from "../progress/PastWorkoutSheet";
import { Answer } from "../progress/parts";
import { Disconnect, PermissionsSheet } from "./AccessSheets";
import { Newest } from "./Activity";
import { Back, Section, useReader } from "./parts";
import { agentName, connectedOn, lastUsed } from "./words";

export function AgentScreen({ id }: { id: string }) {
  const { t } = useTranslation();
  const connections = useQuery(connectionsQuery);
  const agent = connections.data?.connections.find((one) => one.id === id);
  const back = <Back to={{ to: "/agents" }} label={t("agents.all_agents")} />;
  if (agent) return <Agent agent={agent} back={back} />;
  if (connections.data)
    return (
      <Page title={t("agents.gone")} back={back}>
        <p>{t("agents.gone_body")}</p>
      </Page>
    );
  return (
    <Page title={t("agents.title")} back={back}>
      <Answer query={connections}>{() => null}</Answer>
    </Page>
  );
}

function Agent({ agent, back }: { agent: Connection; back: ReactNode }) {
  const reader = useReader();
  const { t } = reader;
  const wide = useMediaQuery(WIDE);
  const navigate = useNavigate();
  const pain = useQuery(meQuery).data?.health_consent ?? false;
  const [asking, setAsking] = useState<"permissions" | "disconnect" | null>(null);

  const name = agentName(t, agent.name);
  const may = withWords(agent.scopes);
  const since = t("agents.sentences", {
    a: agent.host ?? t("agents.not_verified"),
    b: connectedOn(agent.connected_at, reader),
  });
  const used = lastUsed(agent, reader);

  const disconnected = async () => {
    // First away from here, so that the page does not say for a moment that it is not connected.
    await navigate({ to: "/agents", replace: true });
    await forgetAgent(agent.id);
    void outdateAgents();
    showNotice({ message: t("agents.disconnect.done", { name }) });
    // The button that had the focus is gone with its page.
    document.getElementById("main")?.focus();
  };

  const did = (
    <div className="agents__did">
      <Newest agent={agent.id} />
    </div>
  );
  return (
    <Page
      title={<span className="agents__name">{name}</span>}
      subtitle={
        wide ? (
          t("agents.sentences", { a: since, b: used })
        ) : (
          <>
            <span className="agents__fact">{since}</span>
            <span className="agents__fact">{used}</span>
          </>
        )
      }
      back={back}
    >
      <PastWorkouts>
        <div className="agents agents--one">
          {/* On a computer what it did comes first, at the left, also for the keyboard. */}
          {wide && did}
          <div className="agents__access">
            <Section heading={t("agents.permissions.heading")}>
              {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
              <ul role="list" className="agents__lines">
                {may.map((permission) => (
                  <li key={permission}>
                    <Row
                      leading={<Icon name="tick" />}
                      title={t(`connect.${PERMISSIONS[permission]}.label`)}
                      detail={permissionHint(t, permission, { offered: may, on: may, pain })}
                    />
                  </li>
                ))}
              </ul>
              <Button size="small" className="agents__change" onClick={() => setAsking("permissions")}>
                {t("agents.permissions.change")}
              </Button>
              <p className="agents__quiet">{t("connect.never")}</p>
            </Section>
          </div>
          {!wide && did}
          <div className="agents__end">
            <Button variant="danger" block onClick={() => setAsking("disconnect")}>
              {t("agents.disconnect.button")}
            </Button>
          </div>
        </div>
      </PastWorkouts>
      {asking === "permissions" && (
        <PermissionsSheet agent={agent} name={name} pain={pain} onClose={() => setAsking(null)} />
      )}
      {asking === "disconnect" && (
        <Disconnect id={agent.id} name={name} onClose={() => setAsking(null)} onDone={disconnected} />
      )}
    </Page>
  );
}
