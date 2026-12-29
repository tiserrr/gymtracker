import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { SignOutButton } from "../../components/SignOut";
import { AuthLayout } from "../auth/AuthLayout";

/** What `/connect?error=` may say: the server sends the browser there (`oauth/routes.py`). */
const IN_THE_ADDRESS = ["unknown_agent", "redirect_not_allowed", "request_invalid", "try_later"] as const;
/** What the server answers about a request. */
const ABOUT_A_REQUEST = ["request_not_found", "request_decided", "not_in_demo"] as const;

export type Reason =
  | (typeof IN_THE_ADDRESS)[number]
  | (typeof ABOUT_A_REQUEST)[number]
  | "other_browser"; // the emailed link, opened in another browser than the agent waits in

/** Anyone can write an address, so it can only choose among its own four. */
export const reasonInAddress = (code: string): Reason =>
  IN_THE_ADDRESS.find((known) => known === code) ?? "try_later";

export const reasonInAnswer = (code: string): Reason | undefined =>
  ABOUT_A_REQUEST.find((known) => known === code);

const PRIMARY = buttonClass("primary", "regular", true);

/**
 * "Couldn't connect" (connect-failed-*, connect-other-browser-*): one page, one way on. It often
 * takes the place of another page, so its heading takes the focus and a screen reader says it.
 */
export function CouldntConnect({ reason }: { reason: Reason }) {
  const { t } = useTranslation();
  const me = useQuery(meQuery).data;
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  return (
    <AuthLayout>
      <h1 ref={heading} className="auth__title t-large" tabIndex={-1}>
        {t(`connect.failed.${reason}.title`)}
      </h1>
      <p className="auth__message auth__message--last">{t(`connect.failed.${reason}.body`)}</p>
      {reason === "not_in_demo" ? (
        <SignOutButton className={PRIMARY}>{t("demo_banner.leave")}</SignOutButton>
      ) : reason === "request_decided" && me ? (
        <Link to="/agents" className={PRIMARY}>
          {t("connect.open_agents")}
        </Link>
      ) : (
        <Link to={me ? "/" : "/sign-in"} className={PRIMARY}>
          {t(me ? "connect.to_today" : "connect.sign_in")}
        </Link>
      )}
    </AuthLayout>
  );
}
