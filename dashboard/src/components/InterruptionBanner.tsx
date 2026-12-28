import type { Interruption } from '../api';
import { clock, duration } from '../format';

/** Shown when every PC goes silent at once. Stays until someone has read it, also after the PCs are back. */
export function InterruptionBanner({ event, onDismiss }: { event: Interruption; onDismiss: () => void }) {
  const over = event.endedAt !== null;
  return (
    <section className="mx-4 mt-3 rounded-xl bg-red-50 px-4 py-3 text-sm text-red-950 ring-1 ring-red-200" role="alert">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h2 className="font-semibold">
            {over ? `The PCs are back (${clock(event.startedAt)} to ${clock(event.endedAt)})` : `All ${event.pcs} PCs stopped responding at ${clock(event.startedAt)}`}
          </h2>
          <p className="mt-0.5">
            {over
              ? 'These customers were playing. They can log in again with their PIN.'
              : 'Probably a brownout, or the switch lost power. The timers are stopped and everyone keeps their time.'}
          </p>
        </div>
        <button onClick={onDismiss} className="shrink-0 font-medium underline">
          Got it
        </button>
      </div>
      <ul className="mt-2 space-y-1">
        {event.customers.map((c) => (
          <li key={c.pcName} className="flex justify-between gap-3">
            <span>
              {c.username} · {c.pcName}
            </span>
            <span className="font-mono">{duration(c.remainingSec)} left</span>
          </li>
        ))}
      </ul>
    </section>
  );
}
