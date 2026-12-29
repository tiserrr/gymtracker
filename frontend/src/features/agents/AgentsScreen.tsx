// The Agents page (agents-*, agents-empty-*; redesign spec §8.1): who is connected, what they did
// and how to connect another. With nobody connected it says what an agent is for. Beside it stand
// the full list of what they did and the steps to connect.
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";

import { type Connection, connectionsQuery } from "../../api/agents";
import { meQuery } from "../../api/queries";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Row } from "../../components/Row";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Page } from "../placeholders/Page";
import { PastWorkouts } from "../progress/PastWorkoutSheet";
import { Answer } from "../progress/parts";
import { AllActivity, Newest } from "./Activity";
import { Address, Steps } from "./HowToConnect";
import { Back, Onward, Section, useReader } from "./parts";
import { WhatYouCanSay } from "./WhatYouCanSay";
import { agentName, lastUsed, mayDo } from "./words";

export function AgentsScreen() {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const connections = useQuery(connectionsQuery);
  const none = connections.data?.connections.length === 0;
  return (
    <Page
      title={t("agents.title")}
      subtitle={none && <span className="agents__fact">{t("agents.intro")}</span>}
      // On the phone the page opens from Settings; the menu holds it on a computer.
      back={!wide && <Back to={{ to: "/settings" }} label={t("agents.to_settings")} />}
    >
      <PastWorkouts>
        <Answer query={connections}>
          {({ address, connections: agents }) =>
            agents.length > 0 ? (
              <Connected agents={agents} address={address} />
            ) : (
              <NobodyYet address={address} />
            )
          }
        </Answer>
      </PastWorkouts>
    </Page>
  );
}

function Connected({ agents, address }: { agents: Connection[]; address: string }) {
  const { t } = useTranslation();
  // On a computer the way to connect another stands under the list, beside what they did.
  const wide = useMediaQuery(WIDE);
  const did = (
    <div className="agents__did">
      <Newest />
    </div>
  );
  return (
    <div className="agents agents--connected">
      <section className="agents__who">
        <h2 className="visually-hidden">{t("agents.connected")}</h2>
        {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
        <ul role="list" className="agents__lines">
          {agents.map((agent) => (
            <li key={agent.id}>
              <AgentRow agent={agent} />
            </li>
          ))}
        </ul>
      </section>
      {!wide && did}
      <div className="agents__another">
        <Section heading={t("agents.connect.another")} body={t("agents.connect.another_body")}>
          <Address address={address} />
          <Onward to={{ to: "/agents/connect" }}>{t("agents.connect.steps")}</Onward>
        </Section>
      </div>
      {wide && did}
    </div>
  );
}

function AgentRow({ agent }: { agent: Connection }) {
  const reader = useReader();
  const { t, locale } = reader;
  return (
    <Row
      to={{ to: "/agents/$connectionId", params: { connectionId: agent.id } }}
      title={<span className="agents__name t-3">{agentName(t, agent.name)}</span>}
      detail={
        <span className="agents__about">
          {/* Spaces between the lines, which a screen reader reads as one. */}
          <span>{agent.host ?? t("agents.not_verified")}</span>{" "}
          <span className="agents__may">{mayDo(t, agent.scopes, locale)}</span>{" "}
          <span>{lastUsed(agent, reader)}</span>
        </span>
      }
      trailing={<Icon name="chevron-right" />}
    />
  );
}

function NobodyYet({ address }: { address: string }) {
  return (
    <div className="agents agents--empty">
      <div>
        <WhatYouCanSay />
        <Newest unlessNone />
      </div>
      <HowTo address={address} />
    </div>
  );
}

/** The address and the steps; in the demo, why there are none. */
function HowTo({ address }: { address: string }) {
  const { t } = useTranslation();
  const demo = useQuery(meQuery).data?.is_demo;
  if (demo)
    return (
      <Section heading={t("agents.connect.heading")}>
        <p>{t("agents.connect.demo")}</p>
      </Section>
    );
  return (
    <div>
      <Section heading={t("agents.connect.heading")} body={t("agents.connect.body")}>
        <Address address={address} />
      </Section>
      <Steps />
    </div>
  );
}

/** "See the steps": the same as with nobody connected, on a page of its own. */
export function ConnectSteps() {
  const { t } = useTranslation();
  const connections = useQuery(connectionsQuery);
  const demo = useQuery(meQuery).data?.is_demo;
  return (
    <Page
      title={t("agents.connect.heading")}
      subtitle={demo ? undefined : t("agents.connect.body")}
      back={<Back to={{ to: "/agents" }} label={t("agents.all_agents")} />}
    >
      <div className="agents agents--steps">
        {demo ? (
          <p>{t("agents.connect.demo")}</p>
        ) : (
          <Answer query={connections}>
            {({ address }) => (
              <>
                <Address address={address} />
                <Steps />
              </>
            )}
          </Answer>
        )}
      </div>
    </Page>
  );
}

/** "See all": everything that is kept, of all agents or of one. */
export function ActivityScreen({ agent }: { agent?: string }) {
  const { t } = useTranslation();
  const connections = useQuery({ ...connectionsQuery, enabled: agent !== undefined });
  const one = connections.data?.connections.find(({ id }) => id === agent);
  const name = one && agentName(t, one.name);
  return (
    <Page
      title={t(agent ? "agents.what_it_did" : "agents.what_they_did")}
      subtitle={name && <span className="agents__name">{name}</span>}
      back={
        agent ? (
          <Back
            to={{ to: "/agents/$connectionId", params: { connectionId: agent } }}
            label={name ?? t("controls.back")}
          />
        ) : (
          <Back to={{ to: "/agents" }} label={t("agents.all_agents")} />
        )
      }
    >
      <PastWorkouts>
        <div className="agents agents--all">
          <AllActivity agent={agent} />
        </div>
      </PastWorkouts>
    </Page>
  );
}
