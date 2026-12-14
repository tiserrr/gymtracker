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
}

export function ErrorState({ body, title, onRetry, action, headingLevel = 2 }: ErrorStateProps) {
  const { t } = useTranslation();
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="state state--error" role="alert">
      <Heading className="state__title">{title ?? t("errors.heading")}</Heading>
      <p className="state__body">{body}</p>
      {(onRetry || action) && (
        <div className="state__action">
          {onRetry && <Button onClick={onRetry}>{t("errors.retry")}</Button>}
          {action}
        </div>
      )}
    </div>
  );
}
