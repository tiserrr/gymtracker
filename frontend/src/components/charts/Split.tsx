// Two amounts against each other (progress-wall "Balance, in sets"): both as text, and as the two
// parts of one bar. Numbers only, no judgement about which should be larger.
import { useTranslation } from "react-i18next";

interface Side {
  label: string;
  value: number;
}

export function Split({ left, right }: { left: Side; right: Side }) {
  const { i18n } = useTranslation();
  const number = new Intl.NumberFormat(i18n.language, { maximumFractionDigits: 1 });
  const total = left.value + right.value;
  return (
    <div className="split">
      <p className="split__text">
        {[left, right].map(({ label, value }, i) => (
          <span key={i}>
            {label} <b>{number.format(value)}</b>
          </span>
        ))}
      </p>
      <div className="split__bars" aria-hidden="true">
        {[left, right].map(({ value }, i) =>
          value > 0 ? (
            <span
              key={i}
              className={i === 0 ? "split__bar" : "split__bar split__bar--right"}
              style={{ width: `${Math.round((value / total) * 10_000) / 100}%` }}
            />
          ) : null,
        )}
      </div>
    </div>
  );
}
