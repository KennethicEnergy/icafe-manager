import type { Theme } from './theme';

export type Role = 'owner' | 'staff';

export const ROLE_NAMES: Record<Role, string> = { owner: 'Super admin', staff: 'Admin' };

export interface Staff {
  id: number;
  username: string;
  role: Role;
}

export interface Pc {
  name: string;
  online: boolean;
  ip: string | null;
  version: string | null;
  maintenance: boolean;
  unlockedUntil: number | null;
  lastSeenAt: number;
  viewing: boolean;
  session: { customerId: number; username: string; startedAt: number; remainingSec: number; site: string | null } | null;
}

export interface Customer {
  id: number;
  username: string;
  fullName: string | null;
  balanceSec: number;
  banned: boolean;
  createdAt: number;
  lastSeenAt: number | null;
  playing: boolean;
}

export interface CustomerDetail extends Customer {
  birthDate: string | null;
  age: number | null;
  sessions: { id: number; pcName: string; startedAt: number; endedAt: number | null; usedSec: number; endReason: string | null }[];
  topups: { id: number; pesos: number; addedSec: number; note: string | null; createdAt: number; staff: string | null }[];
}

export interface Promo {
  minPesos: number;
  bonusMinutes: number;
}

export interface Settings {
  shopName: string;
  ratePerHour: number;
  promos: Promo[];
  rebootOnEnd: boolean;
  theme: Theme;
  accent: string;
  allowRegistration: boolean;
  webActivity: boolean;
  liveView: boolean;
  freeMinutesPerDay: number;
  forgotPin: boolean;
  topSpenders: boolean;
  printing: boolean;
  printEmail: string;
  store: boolean;
  storeName: string;
}

export type PublicShop = Pick<Settings, 'shopName' | 'theme' | 'accent'>;

export interface SiteVisit {
  site: string;
  seconds: number;
  lastAt: number;
}

export interface Interruption {
  startedAt: number;
  endedAt: number | null;
  pcs: number;
  customers: { pcName: string; username: string; remainingSec: number }[];
}

export interface PinRequest {
  id: number;
  customerId: number;
  username: string;
  fullName: string;
  birthDate: string;
  age: number;
  pcName: string;
  createdAt: number;
}

export interface PrintJob {
  id: number;
  customerId: number;
  username: string;
  pcName: string;
  fileName: string;
  bytes: number;
  copies: number;
  color: boolean;
  note: string | null;
  status: 'waiting' | 'printed' | 'cancelled';
  createdAt: number;
  handledBy: string | null;
  hasFile: boolean;
  opensInBrowser: boolean;
}

export interface StoreItem {
  id: number;
  name: string;
  price: number;
  in_stock: number;
  sort: number;
}

export interface Order {
  id: number;
  customerId: number;
  username: string;
  pcName: string;
  total: number;
  note: string | null;
  status: 'waiting' | 'delivered' | 'cancelled';
  createdAt: number;
  handledBy: string | null;
  lines: { name: string; price: number; qty: number }[];
}

export interface CashCount {
  id: number;
  staff: string;
  since: number;
  createdAt: number;
  expected: number;
  counted: number;
  note: string | null;
}

export interface ActivityEvent {
  id: number;
  at: number;
  staff: string;
  role: string;
  action: string;
  detail: string;
}

export interface ScreenView {
  id: number;
  staff: string;
  pcName: string;
  customer: string;
  startedAt: number;
  endedAt: number | null;
}

export interface Summary {
  today: { day: string; pesos: number; topups: number; sessions: number; hours: number };
  days: { day: string; pesos: number; topups: number; sessions: number; hours: number }[];
  recent: { id: number; pesos: number; addedSec: number; note: string | null; createdAt: number; customer: string; staff: string | null }[];
}

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, options: { method?: string; body?: unknown } = {}): Promise<T> {
  const response = await fetch(path, {
    method: options.method ?? 'GET',
    headers: options.body !== undefined ? { 'content-type': 'application/json' } : undefined,
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    credentials: 'same-origin',
  });
  const text = await response.text();
  const data = text ? JSON.parse(text) : null;
  if (!response.ok) {
    if (response.status === 401 && path !== '/api/auth/login') window.dispatchEvent(new Event('cafetime:logout'));
    throw new ApiError(data?.error ?? `Request failed (${response.status})`, response.status);
  }
  return data as T;
}

/** Same rule as the server: base minutes from the hourly rate, plus the biggest promo that applies. */
export function quote(pesos: number, settings: Settings) {
  const baseMinutes = Math.floor((pesos / settings.ratePerHour) * 60);
  const promo = [...settings.promos].filter((p) => pesos >= p.minPesos).sort((a, b) => b.minPesos - a.minPesos)[0];
  const bonusMinutes = promo ? promo.bonusMinutes : 0;
  return { baseMinutes, bonusMinutes, totalMinutes: baseMinutes + bonusMinutes };
}
