// One quiet line on Today in the first seven days of a month (spec §6): last month's page is
// ready, until it is opened or closed on this device. It never holds Today up: without an answer
// from the server there is simply no line.
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useReducer, useRef } from "react";
import { useTranslation } from "react-i18next";

import { recordsQuery } from "../../api/progress";
import { meQuery } from "../../api/queries";
import { monthName, monthTotals } from "../progress/format";
import { isMonthSeen, lastMonth, markMonthSeen } from "../progress/monthSeen";
import { useUnits } from "../../lib/useUnits";
import { useUserDate } from "./useUserDate";

/** The days of a month it is said on. */
const DAYS = 7;

export function MonthCard() {
  const { t, i18n } = useTranslation();
  const units = useUnits();
  const date = useUserDate();
  const month = lastMonth(date);
  const user = useQuery(meQuery).data?.id;
  const [, lookAgain] = useReducer((times: number) => times + 1, 0);
  const due = Number(date.slice(8)) <= DAYS && !!user && !isMonthSeen(user, month);
  const records = useQuery({ ...recordsQuery, enabled: due });
  const card = useRef<HTMLDivElement>(null);
  const line = records.data?.months.find((found) => found.month === month);
  if (!due || !line) return null;

  const name = monthName(month, i18n.language);
  const close = () => {
    // The button goes with the line: the focus moves to what stands after it, else before it.
    const beside = (card.current!.nextElementSibling ?? card.current!.previousElementSibling) as HTMLElement;
    const target = beside.querySelector<HTMLElement>("h2") ?? beside;
    target.tabIndex = -1;
    target.focus({ preventScroll: true });
    markMonthSeen(user, month);
    lookAgain();
  };
  return (
    <div ref={card} className="today__month">
      <p className="today__month-say">
        {t("today.month.ready", { month: name, totals: monthTotals(t, line, units, i18n.language) })}
      </p>
      <Link
        to="/progress/months/$month"
        params={{ month }}
        className="today__month-action"
        onClick={() => markMonthSeen(user, month)}
      >
        {t("today.month.open")}
      </Link>
      <button
        type="button"
        className="today__month-action today__month-action--quiet"
        aria-label={t("today.month.close_label", { month: name })}
        onClick={close}
      >
        {t("today.month.close")}
      </button>
    </div>
  );
}
