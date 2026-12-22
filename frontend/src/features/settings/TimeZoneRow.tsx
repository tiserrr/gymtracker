// The time zone as a row (setup-*, settings-*): its name, the city chosen and a chevron. The
// whole row is a native select laid over it, so the phone opens its own wheel and a computer
// its list, and screen readers hear one "Time zone" combobox.
import { useId } from "react";
import { useTranslation } from "react-i18next";

import { Icon } from "../../components/Icon";
import { timeZoneOptions } from "../../lib/time";

/** "Europe/Berlin" -> "Berlin", "America/Argentina/Buenos_Aires" -> "Buenos Aires". */
export function cityOf(zone: string): string {
  return zone.split("/").pop()!.replaceAll("_", " ");
}

interface TimeZoneRowProps {
  value: string;
  onChange: (zone: string) => void;
  hint?: string;
}

export function TimeZoneRow({ value, onChange, hint }: TimeZoneRowProps) {
  const { t } = useTranslation();
  const id = useId();
  return (
    <div className="row picker-row">
      <span className="row__text">
        <label className="row__title" htmlFor={id}>
          {t("settings.timezone_label")}
        </label>
        {hint && (
          <span id={`${id}-hint`} className="row__detail">
            {hint}
          </span>
        )}
      </span>
      <span className="row__trailing" aria-hidden="true">
        {cityOf(value)}
        <Icon name="chevron-right" />
      </span>
      <select
        id={id}
        className="picker-row__select"
        value={value}
        aria-describedby={hint ? `${id}-hint` : undefined}
        onChange={(event) => onChange(event.target.value)}
      >
        {timeZoneOptions(value).map((zone) => (
          <option key={zone} value={zone}>
            {zone.replaceAll("_", " ")}
          </option>
        ))}
      </select>
    </div>
  );
}
