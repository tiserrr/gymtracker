import { type ReactNode, useId } from "react";

/** A group of white rows under a quiet heading: Settings, Sounds and sheets only (spec §2.3). */
export function SettingsGroup({ heading, children }: { heading: string; children: ReactNode }) {
  const id = useId();
  return (
    <section className="settings__group" aria-labelledby={id}>
      <h2 id={id} className="grouped__heading">
        {heading}
      </h2>
      <div className="grouped">{children}</div>
    </section>
  );
}
