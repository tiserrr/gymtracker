import type { ReactNode } from "react";

interface EmptyStateProps {
  title: string;
  body?: string;
  /** A next step, usually a Button or a link styled as one. */
  action?: ReactNode;
  headingLevel?: 1 | 2 | 3;
}

/** Nothing here yet: say what will appear and, where possible, how to get there. */
export function EmptyState({ title, body, action, headingLevel = 2 }: EmptyStateProps) {
  const Heading = `h${headingLevel}` as const;
  return (
    <div className="state">
      <Heading className="state__title">{title}</Heading>
      {body && <p className="state__body">{body}</p>}
      {action && <div className="state__action">{action}</div>}
    </div>
  );
}
