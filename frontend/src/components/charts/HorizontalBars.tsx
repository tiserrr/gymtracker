// Amounts side by side (progress-wall "Sets per muscle", progress-time "Where the minutes go").
// Every value is printed next to its bar, so this is a table itself and needs no switch to one.

interface HorizontalBarsProps {
  title: string;
  items: { label: string; value: number }[];
  format: (value: number) => string;
}

export function HorizontalBars({ title, items, format }: HorizontalBarsProps) {
  if (items.length === 0) return null;
  const highest = Math.max(...items.map((item) => item.value));
  return (
    <div className="bars">
      <table className="bars__table">
        <caption className="visually-hidden">{title}</caption>
        <tbody>
          {items.map(({ label, value }) => (
            <tr key={label}>
              <th scope="row">
                <span className="bars__label">{label}</span>
              </th>
              <td className="bars__track">
                {value > 0 && (
                  <span
                    className="bars__bar"
                    style={{ width: `${(value / highest) * 100}%` }}
                    aria-hidden="true"
                  />
                )}
              </td>
              <td className="bars__value">{format(value)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
