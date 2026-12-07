export type ScreenKey =
  | 'dashboard'
  | 'predictions'
  | 'learning'
  | 'performance'
  | 'dataset'
  | 'decisions'
  | 'settings';

export type MarketType = 'SPOT' | 'FUTURES';

let inMemoryAccessToken: string | null = null;
const authRequiredListeners = new Set<() => void>();

export function getAccessToken(): string | null {
  return inMemoryAccessToken;
}

export function setAccessToken(token: string): void {
  const trimmed = token.trim();
  inMemoryAccessToken = trimmed.length > 0 ? trimmed : null;
}

export function clearAccessToken(): void {
  inMemoryAccessToken = null;
}

export function onAuthRequired(listener: () => void): () => void {
  authRequiredListeners.add(listener);
  return () => {
    authRequiredListeners.delete(listener);
  };
}

function notifyAuthRequired(): void {
  for (const listener of authRequiredListeners) {
    listener();
  }
}

export class UnauthorizedError extends Error {
  constructor(message = 'Unauthorized') {
    super(message);
    this.name = 'UnauthorizedError';
  }
}

function authHeaders(): Record<string, string> {
  return inMemoryAccessToken ? { Authorization: `Bearer ${inMemoryAccessToken}` } : {};
}

export async function checkAuthStatus(): Promise<{ authRequired: boolean }> {
  const res = await fetch('/api/auth/status');
  if (!res.ok) {
    return { authRequired: false };
  }
  return (await res.json()) as { authRequired: boolean };
}

export async function apiGet<T>(url: string): Promise<T> {
  const res = await fetch(url, { headers: { ...authHeaders() } });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function apiPost<T>(url: string, body?: Record<string, unknown>): Promise<T> {
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...authHeaders() },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  return (await res.json()) as T;
}

export async function apiDownload(url: string, fallbackFilename: string): Promise<void> {
  const res = await fetch(url, { headers: { ...authHeaders() } });
  if (res.status === 401) {
    notifyAuthRequired();
    throw new UnauthorizedError();
  }
  if (!res.ok) {
    const txt = await res.text();
    throw new Error(txt || `HTTP ${res.status}`);
  }
  const disposition = res.headers.get('Content-Disposition') ?? '';
  const match = /filename="([^"]+)"/.exec(disposition);
  const filename = match?.[1] ?? fallbackFilename;
  const blob = await res.blob();
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
}

export function fmtPrice(val: number | null | undefined): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  return val >= 1000
    ? val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })
    : val.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 4 });
}

export function fmtPct(val: number | null | undefined, digits = 2): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return '—';
  const pct = val * 100;
  const sign = pct > 0 ? '+' : '';
  return `${sign}${pct.toFixed(digits)}%`;
}

export function fmtUtc(ts: number | null | undefined): string {
  if (!ts) return '—';
  return new Date(ts).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
}
