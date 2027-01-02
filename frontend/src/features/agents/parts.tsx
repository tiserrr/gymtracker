// What the Agents pages share: the way back, a section with its heading, and what the words of an
// agent depend on.
import { useQuery } from "@tanstack/react-query";
import { Link, type LinkProps } from "@tanstack/react-router";
import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { meQuery } from "../../api/queries";
import { buttonClass } from "../../components/Button";
import { WIDE } from "../../components/Dialog";
import { Icon } from "../../components/Icon";
import { useMediaQuery } from "../../lib/useMediaQuery";
import type { Reader } from "./words";

export function useReader(): Reader {
  const { t, i18n } = useTranslation();
  const settings = useQuery(meQuery).data?.settings;
  return {
    t,
    locale: i18n.language,
    zone: settings?.timezone ?? "UTC",
    units: settings?.units === "lb" ? "lb" : "kg",
  };
}

/** The way back: a round arrow on the phone, a named button in a computer's toolbar. */
export function Back({ to, label }: { to: LinkProps; label: string }) {
  const wide = useMediaQuery(WIDE);
  return wide ? (
    <Link {...to} className={buttonClass("secondary", "small")}>
      {label}
    </Link>
  ) : (
    <Link {...to} className="icon-button" aria-label={label}>
      <Icon name="back" />
    </Link>
  );
}

/** "See all", "See the steps": quiet words with a chevron. */
export function Onward({ to, children, describedBy }: { to: LinkProps; children: string; describedBy?: string }) {
  return (
    <Link {...to} className="agents__onward" aria-describedby={describedBy}>
      {children}
      <Icon name="chevron-right" />
    </Link>
  );
}

interface SectionProps {
  heading: string;
  /** One line under the heading. */
  body?: string;
  /** At the heading's right. */
  aside?: ReactNode;
  children: ReactNode;
}

export function Section({ heading, body, aside, children }: SectionProps) {
  return (
    <section className="agents__section">
      <div className="agents__head">
        <h2 className="t-3">{heading}</h2>
        {aside}
      </div>
      {body && <p className="agents__quiet">{body}</p>}
      {children}
    </section>
  );
}
