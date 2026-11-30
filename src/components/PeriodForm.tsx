// Period picker for the report screens (blueprint SPEC-135: report state lives in
// the URL, so a screen is shareable and a reload is reproducible). It posts to the
// current path with GET and carries any extra active filters through hidden inputs,
// so changing the period never silently drops a drill-down.
import { formatDate } from '@/lib/domain/date';

export default function PeriodForm({
  from,
  to,
  extra = {},
  label = 'Apply period',
}: {
  from: string;
  to: string;
  extra?: Record<string, string>;
  label?: string;
}) {
  return (
    <form method="get" className="row-grid" style={{ marginBottom: 14, alignItems: 'end' }}>
      <label>
        From
        <input type="date" name="from" defaultValue={from} />
      </label>
      <label>
        To
        <input type="date" name="to" defaultValue={to} />
      </label>
      {Object.entries(extra).map(([key, value]) => (
        <input key={key} type="hidden" name={key} value={value} />
      ))}
      <div>
        <button type="submit" className="primary">
          {label}
        </button>
      </div>
      <p className="small muted" style={{ gridColumn: '1 / -1', margin: 0 }}>
        Showing {formatDate(from)} → {formatDate(to)}. Opening balances fold everything before the first day.
      </p>
    </form>
  );
}
