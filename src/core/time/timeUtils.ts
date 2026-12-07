export const HOUR_MS = 3_600_000;

export function floorToHourUtc(timestampMs: number): number {
  return Math.floor(timestampMs / HOUR_MS) * HOUR_MS;
}

export function isExactHourBoundary(timestampMs: number): boolean {
  return Number.isFinite(timestampMs) && timestampMs > 0 && timestampMs % HOUR_MS === 0;
}

export function nextHourUtc(timestampMs: number, hoursAhead = 1): number {
  return floorToHourUtc(timestampMs) + hoursAhead * HOUR_MS;
}

export function formatUtcIso(timestampMs: number): string {
  return new Date(timestampMs).toISOString();
}

export function getTradingSession(utcHour: number): 'ASIA' | 'LONDON' | 'NY' | 'LONDON_NY_OVERLAP' {
  if (utcHour >= 13 && utcHour < 16) return 'LONDON_NY_OVERLAP';
  if (utcHour >= 8 && utcHour < 13) return 'LONDON';
  if (utcHour >= 16 && utcHour < 22) return 'NY';
  return 'ASIA';
}
