import { type ReactNode, useEffect, useState } from "react";
import { useTranslation } from "react-i18next";

interface PageProps {
  title: ReactNode;
  /** One line under the title. */
  subtitle?: ReactNode;
  /** A lighter line: under the subtitle on the phone, at the title's right on the desktop. */
  aside?: ReactNode;
  /** Something new to look at: under the lines of the title ("Claude changed Friday"). */
  notice?: ReactNode;
  /** Toolbar controls: top right, above the title on the phone, 20 from the top on desktop. */
  tools?: ReactNode;
  /** A quiet line about the screen: top left on the phone, above the title on desktop. */
  note?: string;
  /** The way back (a link or button): top left on the phone, with the tools on desktop. */
  back?: ReactNode;
  /** While true the title shows at once and the content says "Loading" after 400 ms. */
  loading?: boolean;
  children?: ReactNode;
}

/** How long a page may load before it says so (spec §8): a quick answer never flickers. */
export const LOADING_DELAY_MS = 400;

export function Loading() {
  const { t } = useTranslation();
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), LOADING_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);
  return <p role="status">{shown ? t("app.loading") : ""}</p>;
}

/**
 * A signed-in screen in flat content (spec §2.3): a top row for the way back and the tools, the
 * large title, then the content. Styles in `styles/shell.css`.
 */
export function Page({
  title,
  subtitle,
  aside,
  notice,
  tools,
  note,
  back,
  loading = false,
  children,
}: PageProps) {
  return (
    <div className="frame">
      {note && <p className="frame__note">{note}</p>}
      <div className="frame__top">
        {back && <div className="frame__back">{back}</div>}
        {tools && <div className="frame__tools">{tools}</div>}
      </div>
      <header className="frame__head">
        <h1 className="frame__title t-large">{title}</h1>
        {subtitle && <p className="frame__subtitle">{subtitle}</p>}
        {aside && <p className="frame__aside">{aside}</p>}
        {notice}
      </header>
      <div className="frame__body">{loading ? <Loading /> : children}</div>
    </div>
  );
}
