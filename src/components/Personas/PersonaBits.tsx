/**
 * Shared, flat presentation primitives for persona views and the dashboard.
 * No nested panels: each view owns one heading and divides its own content with
 * hairlines, so these components can mount inside an existing panel without
 * becoming card-in-card.
 */
import type { ReactNode } from 'react';
import { Button, cx } from '../settings/SettingsKit';

export function ViewHeading({
  id,
  title,
  description,
  action,
}: {
  id: string;
  title: string;
  description: string;
  action?: ReactNode;
}) {
  return (
    <header className="mb-6 border-b border-canvas-hairline pb-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h2 id={id} className="font-display text-[28px] leading-tight tracking-display text-ink">{title}</h2>
          <p className="mt-2 max-w-[68ch] text-[13px] leading-relaxed text-ink-muted">{description}</p>
        </div>
        {action && <div className="flex shrink-0 flex-wrap items-center gap-2">{action}</div>}
      </div>
    </header>
  );
}

export function Subhead({ children, hint }: { children: ReactNode; hint?: string }) {
  return (
    <div className="mb-3 mt-8 first:mt-0">
      <h3 className="text-[14px] font-semibold text-ink">{children}</h3>
      {hint && <p className="mt-1 max-w-[64ch] text-[12px] leading-relaxed text-ink-muted">{hint}</p>}
    </div>
  );
}

export interface DataItem {
  label: string;
  value: ReactNode;
  hint?: string;
}

export function DataList({ items }: { items: DataItem[] }) {
  return (
    <dl className="grid grid-cols-1 gap-x-10 sm:grid-cols-2">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-1 border-b border-canvas-hairline py-3">
          <dt className="text-[12px] text-ink-muted">{item.label}</dt>
          <dd className="min-w-0 text-[14px] text-ink-soft">
            {item.value}
            {item.hint && <span className="mt-1 block text-[12px] leading-relaxed text-ink-muted">{item.hint}</span>}
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function LoadingLine({ label = 'Loading local data' }: { label?: string }) {
  return (
    <p role="status" className="rounded-xl border border-canvas-hairline bg-canvas-inset px-4 py-3 text-[13px] text-ink-muted">
      {label}…
    </p>
  );
}

export function LoadError({
  label,
  message,
  onRetry,
}: {
  label: string;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div role="alert" className="rounded-xl border border-dark-danger/30 bg-dark-danger/[0.06] px-4 py-4">
      <p className="text-[13px] font-medium text-ink">Couldn’t load {label}</p>
      <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">{message}</p>
      <Button size="sm" onClick={onRetry} className="mt-3 min-h-11">Try again</Button>
    </div>
  );
}

/** Explicit empty state: a metric with no trustworthy source is never zero. */
export function NotMeasured({ why, label = 'Not measured yet' }: { why: string; label?: string }) {
  return (
    <div role="status" className="rounded-xl border border-dashed border-canvas-hairline-strong px-4 py-3">
      <p className="text-[13px] font-medium text-ink-soft">{label}</p>
      <p className="mt-1 text-[12px] leading-relaxed text-ink-muted">{why}</p>
    </div>
  );
}

export function EmptyRecords({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return (
    <div className="rounded-xl border border-canvas-hairline bg-canvas-inset px-6 py-8 text-center">
      <p className="font-display text-[20px] leading-tight text-ink-soft">{title}</p>
      <p className="mx-auto mt-2 max-w-[46ch] text-[12.5px] leading-relaxed text-ink-muted">{description}</p>
      {action && <div className="mt-4 flex justify-center">{action}</div>}
    </div>
  );
}

export interface TableColumn<T> {
  key: string;
  header: string;
  render: (row: T) => ReactNode;
  align?: 'left' | 'right';
}

export function SimpleTable<T>({
  caption,
  columns,
  rows,
  rowKey,
  empty,
}: {
  caption: string;
  columns: TableColumn<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  empty?: ReactNode;
}) {
  if (rows.length === 0) return <>{empty}</>;
  return (
    <div className="overflow-x-auto">
      <table className="w-full min-w-[520px] border-collapse text-left">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            {columns.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={cx(
                  'border-b border-canvas-hairline px-3 py-2.5 text-[12px] font-medium text-ink-muted',
                  column.align === 'right' && 'text-right',
                )}
              >
                {column.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={rowKey(row)} className="border-b border-canvas-hairline last:border-0">
              {columns.map((column) => (
                <td
                  key={column.key}
                  className={cx(
                    'px-3 py-3 align-top text-[13px] text-ink-soft',
                    column.align === 'right' && 'text-right tabular-nums',
                  )}
                >
                  {column.render(row)}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
