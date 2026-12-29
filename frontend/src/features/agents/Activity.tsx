// What agents did, day by day (agents-*, agent-*). A change leads to its review while the person has
// not answered it, then to its plan's history; a
// logged workout opens; what is gone since stays in the list and leads nowhere. A page showing
// this stands inside `PastWorkouts`, which holds the opened workout.
import { useInfiniteQuery } from "@tanstack/react-query";
import { type CSSProperties, useId } from "react";
import { useTranslation } from "react-i18next";

import { type ActivityLine, activityQuery } from "../../api/agents";
import brassBlock from "../../assets/b-bra.png?url";
import graphiteBlock from "../../assets/b-rub.png?url";
import { Button } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { Row } from "../../components/Row";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { useDeletedWorkouts, useOpenWorkout } from "../progress/PastWorkoutSheet";
import { Answer } from "../progress/parts";
import { Onward, Section, useReader } from "./parts";
import { activityWords, agentName, byDay, dayHeading, picturesOf, type Reader } from "./words";

/** The newest lines a page shows before "See all"; the phone's list has more under it. */
const NEWEST = { phone: 4, phoneOne: 5, wide: 8 };
/** Lines asked for at a time where all are shown. */
const PAGE = 30;

/** A workout's sets as blocks, four in a row, brass for a personal best. */
export function Blocks({ sets, size }: { sets: boolean[]; size: number }) {
  return (
    <span className="agents__blocks" style={{ "--agents-block": `${size}px` } as CSSProperties} aria-hidden="true">
      {sets.map((best, index) => (
        <img key={index} src={best ? brassBlock : graphiteBlock} alt="" width={size} height={size} />
      ))}
    </span>
  );
}

interface LineProps {
  line: ActivityLine;
  reader: Reader;
  /** Say which agent it was: left out on the agent's own page. */
  named: boolean;
}

const wayTo = (planId: string, unseen: boolean) =>
  unseen
    ? ({ to: "/plan/$planId", params: { planId }, search: { review: true } } as const)
    : ({ to: "/plan/$planId/history", params: { planId } } as const);

function Line({ line, reader, named }: LineProps) {
  const { t } = reader;
  const wide = useMediaQuery(WIDE);
  const open = useOpenWorkout();
  const { title, detail } = activityWords(line, reader, named ? agentName(t, line.agent) : undefined);
  const { change, workout } = line;
  const pictures = picturesOf(line).slice(0, wide ? 3 : 2);
  const bests = workout?.blocks.filter(Boolean).length ?? 0;
  const planId = change?.plan_id;
  const leads = Boolean(planId || workout);
  return (
    <Row
      title={title}
      detail={detail}
      to={planId ? wayTo(planId, change!.unseen) : undefined}
      onClick={workout ? () => open(workout) : undefined}
      trailing={
        (leads || pictures.length > 0) && (
          <>
            {pictures.map(({ slug, name, images }) => (
              <Photo key={slug} slug={slug} name={name} src={photoSrc(slug, images)} size={40} />
            ))}
            {workout && <Blocks sets={workout.blocks} size={16} />}
            {bests > 0 && <span className="visually-hidden">{t("wall.bests", { count: bests })}</span>}
            {leads && <Icon name="chevron-right" />}
          </>
        )
      }
    />
  );
}

function Days({ lines, named, level }: { lines: ActivityLine[]; named: boolean; level: 2 | 3 }) {
  const reader = useReader();
  const deleted = useDeletedWorkouts();
  const id = useId();
  const Heading = `h${level}` as const;
  // Deleted on this device a moment ago: the server's list follows.
  const now = lines.map((line) =>
    line.workout && deleted.has(line.workout.id) ? { ...line, workout: null } : line,
  );
  return byDay(now, reader.zone).map(({ day, lines: ofDay }) => (
    <div key={day} className="agents__day">
      <Heading id={`${id}-${day}`} className="agents__date">
        {dayHeading(day, reader)}
      </Heading>
      {/* Safari drops the list role from a list without list styles, so it is restated. */}
      {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
      <ul role="list" className="agents__lines" aria-labelledby={`${id}-${day}`}>
        {ofDay.map((line) => (
          <li key={line.id}>
            <Line line={line} reader={reader} named={named} />
          </li>
        ))}
      </ul>
    </div>
  ));
}

const linesOf = (pages: { lines: ActivityLine[] }[]) => pages.flatMap((page) => page.lines);

/** The newest of it, with the way to the rest. Without `agent`, of all agents. */
export function Newest({ agent, unlessNone = false }: { agent?: string; unlessNone?: boolean }) {
  const { t } = useTranslation();
  const shown = useMediaQuery(WIDE) ? NEWEST.wide : agent ? NEWEST.phoneOne : NEWEST.phone;
  // The same number asked for at every width, so that turning a phone asks for nothing.
  const activity = useInfiniteQuery(activityQuery(agent, NEWEST.wide));
  const lines = linesOf(activity.data?.pages ?? []);
  if (unlessNone && lines.length === 0) return null;
  const rest = activity.hasNextPage || lines.length > shown;
  return (
    <Section
      heading={t(agent ? "agents.what_it_did" : "agents.what_they_did")}
      aside={
        rest && <Onward to={{ to: "/agents/activity", search: { agent } }}>{t("agents.see_all")}</Onward>
      }
    >
      <Answer query={activity}>
        {() =>
          lines.length > 0 ? (
            <Days lines={lines.slice(0, shown)} named={!agent} level={3} />
          ) : (
            <p className="agents__quiet">{t("agents.nothing_yet")}</p>
          )
        }
      </Answer>
    </Section>
  );
}

/** All that is kept, a page at a time. */
export function AllActivity({ agent }: { agent?: string }) {
  const { t } = useTranslation();
  const activity = useInfiniteQuery(activityQuery(agent, PAGE));
  const { hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = activity;
  return (
    <Answer query={activity}>
      {({ pages }) => (
        <>
          <Days lines={linesOf(pages)} named={!agent} level={2} />
          {isFetchNextPageError && (
            <p role="alert" className="agents__problem">
              {t("errors.network")}
            </p>
          )}
          {hasNextPage ? (
            <Button className="agents__earlier" busy={isFetchingNextPage} onClick={() => void fetchNextPage()}>
              {t("agents.earlier")}
            </Button>
          ) : (
            <p className="agents__quiet agents__kept">
              {t(linesOf(pages).length > 0 ? "agents.kept" : "agents.nothing_yet")}
            </p>
          )}
        </>
      )}
    </Answer>
  );
}
