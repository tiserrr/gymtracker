// What an agent is for, in four things a person may say (agents-empty-*). The pictures beside
// them are examples, not the person's own training.
import { useTranslation } from "react-i18next";

import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { Photo } from "../../components/Photo";
import { photoSrc } from "../../components/photoCrops";
import { useMediaQuery } from "../../lib/useMediaQuery";
import { Blocks } from "./Activity";
import { Section } from "./parts";

/** The library's own two photos of an exercise. */
const picture = (slug: string, folder: string) =>
  photoSrc(slug, [`${folder}/0.jpg`, `${folder}/1.jpg`]);
const PROGRAM = [
  ["barbell_squat", "Barbell_Squat", "Barbell squat"],
  ["romanian_deadlift", "Romanian_Deadlift", "Romanian deadlift"],
  ["wide-grip_lat_pulldown", "Wide-Grip_Lat_Pulldown", "Wide-grip lat pulldown"],
] as const;
const SETS = [false, false, false, false, false, false, true, false];
/** A lift over eleven workouts, in steps up from the first; a dot where it was a best. */
const LIFT = [0, 0, 1, 1, 2, 2, 2, 2, 3, 3, 4, 4];
const BESTS = [2, 4, 8, 10];

function RisingLine({ width, height }: { width: number; height: number }) {
  const x = (index: number) => 6 + (index / (LIFT.length - 1)) * (width - 12);
  const y = (index: number) => height - 8 - (LIFT[index]! / 4) * (height - 16);
  return (
    <svg className="agents__line" width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden="true">
      <polyline points={LIFT.map((_, index) => `${x(index)},${y(index)}`).join(" ")} />
      {BESTS.map((index) => (
        <circle key={index} cx={x(index)} cy={y(index)} r="4" />
      ))}
    </svg>
  );
}

export function WhatYouCanSay() {
  const { t } = useTranslation();
  const wide = useMediaQuery(WIDE);
  const photo = wide ? 60 : 36;
  const examples = [
    // What a new person wants first: a program. Three exercises of one.
    {
      said: t("agents.say.program"),
      then: t("agents.say.program_then"),
      art: (
        <span className="agents__program">
          {PROGRAM.map(([slug, folder, name]) => (
            <Photo key={slug} slug={slug} name={name} src={picture(slug, folder)} size={wide ? 44 : 28} />
          ))}
        </span>
      ),
    },
    {
      said: t("agents.say.change"),
      then: t("agents.say.change_then"),
      art: (
        <>
          <Photo slug="leg_press" name="Leg press" src={picture("leg_press", "Leg_Press")} size={photo} />
          <Icon name="chevron-right" />
          <Photo slug="barbell_squat" name="Barbell squat" src={picture("barbell_squat", "Barbell_Squat")} size={photo} />
        </>
      ),
    },
    {
      said: t("agents.say.log"),
      then: t("agents.say.log_then"),
      art: <Blocks sets={SETS} size={wide ? 26 : 18} />,
    },
    {
      said: t("agents.say.ask"),
      then: t("agents.say.ask_then"),
      art: wide ? <RisingLine width={146} height={72} /> : <RisingLine width={92} height={52} />,
    },
  ];
  return (
    <div className="agents__say">
      <Section heading={t("agents.say.heading")}>
        {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
        <ul role="list" className="agents__examples">
          {examples.map(({ said, then, art }) => (
            <li key={said} className="agents__example">
              <div className="agents__art">{art}</div>
              <div className="agents__words">
                <p className="agents__said">{t("agents.say.quoted", { text: said })}</p>
                <p className="agents__quiet">{then}</p>
              </div>
            </li>
          ))}
        </ul>
      </Section>
    </div>
  );
}
