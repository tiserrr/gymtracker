import type { ReactNode } from "react";

import { Sheet } from "../../components/Sheet";

interface PageProps {
  title: string;
  /** Extra items in the header, right-aligned (phone only shortcuts, for example). */
  aside?: ReactNode;
  children: ReactNode;
}

/**
 * A signed-in screen: on the phone a dusk field with the title over a sheet; on desktop the
 * same markup becomes the workspace's title bar over a plain panel.
 */
export function Page({ title, aside, children }: PageProps) {
  return (
    <div className="page">
      <header className="field on-dusk page__head">
        <h1 className="page__title">{title}</h1>
        {aside}
      </header>
      <Sheet as="div" className="page__body">
        {children}
      </Sheet>
    </div>
  );
}
