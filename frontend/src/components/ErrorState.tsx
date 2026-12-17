import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";

import { Button } from "./Button";

interface ErrorStateProps {
  /** What went wrong and how to fix it. */
  body: string;
  title?: string;
  onRetry?: () => void;
  /** Instead of (or besides) retrying, e.g. a link back to sign-in. */
  action?: ReactNode;
  headingLevel?: 1 | 2 | 3;
  /**
   * The whole screen failed (spec §8, no-connection-phone): the message stands alone in the
   * middle of the screen with Title 1 and "Try again" as its one primary button. Otherwise it
   * sits where the section would be, with a secondary "Try again".
   */
  whole?: boolean;
}

export function ErrorState({
  body,
  title,
  onRetry,
  action,
  headingLevel = 2,
  whole = false,
}: ErrorStateProps) {
  const { t } = useTranslation();
  const Heading = `h${headingLevel}` as const;
  return (
    <div className={whole ? "state state--error state--whole" : "state state--error"} role="alert">
      <Heading className={whole ? "state__title t-1" : "state__title"}>
        {title ?? t("errors.heading")}
      </Heading>
      <p className="state__body">{body}</p>
      {(onRetry || action) && (
        <div className="state__action">
          {onRetry && (
            <Button variant={whole ? "primary" : "secondary"} onClick={onRetry}>
              {t("errors.retry")}
            </Button>
          )}
          {action}
        </div>
      )}
    </div>
  );
}
