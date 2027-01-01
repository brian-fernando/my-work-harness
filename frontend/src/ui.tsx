import { type ButtonHTMLAttributes, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { visible } from '../../core/shared/visible.ts';
import { call } from './api.ts';

const TONES = { good: 'text-good', warn: 'text-warn', bad: 'text-bad', muted: 'text-muted' };
export type Tone = keyof typeof TONES;

export const Badge = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <span className={`inline-flex items-center gap-1.5 whitespace-nowrap font-medium ${TONES[tone]}`}>
    <span aria-hidden className="size-1.5 rounded-full bg-current" />{children}
  </span>
);

const BUTTONS = {
  primary: 'bg-accent text-on-accent border-transparent hover:brightness-110',
  plain: 'border-line bg-panel hover:border-muted',
  danger: 'border-line bg-panel text-bad hover:border-bad',
};
export const Button = ({ look = 'plain', ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { look?: keyof typeof BUTTONS }) => (
  <button type="button" {...rest} className={`rounded-md border px-3 py-1.5 font-medium ${BUTTONS[look]}`} />
);

export const Panel = ({ title, aside, children }: { title: string; aside?: ReactNode; children: ReactNode }) => (
  <section className="rounded-lg border border-line bg-panel">
    <header className="flex items-center justify-between gap-4 border-b border-line px-4 py-3">
      <h2 className="font-semibold">{title}</h2>{aside}
    </header>
    <div className="p-4">{children}</div>
  </section>
);

export const Notice = ({ tone, children }: { tone: Tone; children: ReactNode }) => (
  <p role={tone === 'bad' ? 'alert' : 'status'} className={`rounded-md border border-current px-3 py-2 ${TONES[tone]}`}>{children}</p>
);

export const Empty = ({ children }: { children: ReactNode }) => <p className="text-muted">{children}</p>;

export const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
export const errorText = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** Loads data and loads it again when `version` changes. Keeps the old data on screen while it does. */
export function useData<T>(path: string, version: number) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState('');
  const latest = useRef(0);
  const load = useCallback(async () => {
    const request = ++latest.current;
    try {
      const result = await call<T>('GET', path);
      if (request === latest.current) { setData(result); setError(''); }
    } catch (problem) {
      if (request === latest.current) setError(errorText(problem));
    }
  }, [path]);
  useEffect(() => { void load(); return () => { latest.current += 1; }; }, [load, version]);
  return { data, setData, error, load };
}

/** Shows any recorded data as labelled text. React escapes it, so it can never run as code. */
export function Facts({ value }: { value: unknown }): ReactNode {
  if (value === null || value === undefined || value === '') return <span className="text-muted">none</span>;
  if (Array.isArray(value)) {
    if (value.length === 0) return <span className="text-muted">none</span>;
    return <ul className="space-y-0.5">{value.map((item, index) => <li key={index}><Facts value={item} /></li>)}</ul>;
  }
  if (typeof value === 'object') {
    return (
      <dl className="grid grid-cols-[minmax(6rem,auto)_1fr] gap-x-4 gap-y-2">
        {Object.entries(value).map(([key, item]) => (
          <div key={key} className="contents"><dt className="text-muted">{visible(key)}</dt><dd className="min-w-0"><Facts value={item} /></dd></div>
        ))}
      </dl>
    );
  }
  return <span className="font-mono text-[13px] break-words whitespace-pre-wrap">{visible(String(value))}</span>;
}
