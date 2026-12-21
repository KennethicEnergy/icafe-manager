import type { Settings } from './db.js';

export interface Quote {
  pesos: number;
  baseMinutes: number;
  bonusMinutes: number;
  totalMinutes: number;
}

/** Turn a peso amount into minutes using the hourly rate plus the biggest promo that applies. */
export function quote(pesos: number, settings: Settings): Quote {
  const baseMinutes = Math.floor((pesos / settings.ratePerHour) * 60);
  const promo = [...settings.promos]
    .filter((p) => pesos >= p.minPesos)
    .sort((a, b) => b.minPesos - a.minPesos)[0];
  const bonusMinutes = promo ? promo.bonusMinutes : 0;
  return { pesos, baseMinutes, bonusMinutes, totalMinutes: baseMinutes + bonusMinutes };
}
