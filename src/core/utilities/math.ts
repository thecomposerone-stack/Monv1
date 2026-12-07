import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

export function sigmoid(x: number): number {
  if (x >= 35) return 1 - 1e-15;
  if (x <= -35) return 1e-15;
  return 1 / (1 + Math.exp(-x));
}

export function softmax(logits: number[]): number[] {
  if (logits.length === 0) return [];
  if (logits.some((v) => !Number.isFinite(v))) {
    throw new Error('softmax requires finite logits');
  }
  const maxLogit = Math.max(...logits);
  const exps = logits.map((v) => Math.exp(Math.max(-35, Math.min(35, v - maxLogit))));
  const sum = exps.reduce((acc, v) => acc + v, 0);
  if (sum <= 0 || !Number.isFinite(sum)) {
    return logits.map(() => 1 / logits.length);
  }
  const floored = exps.map((e) => Math.max(1e-7, e / sum));
  const flooredSum = floored.reduce((acc, v) => acc + v, 0);
  return floored.map((p) => p / flooredSum);
}

export function clip(val: number, min: number, max: number): number {
  if (!Number.isFinite(val)) return 0;
  return Math.max(min, Math.min(max, val));
}

export function safeDivide(numerator: number, denominator: number, fallback = 0): number {
  if (!Number.isFinite(numerator) || !Number.isFinite(denominator) || denominator === 0) {
    return fallback;
  }
  const res = numerator / denominator;
  return Number.isFinite(res) ? res : fallback;
}

export function dotProduct(a: Float64Array | number[], b: Float64Array | number[]): number {
  if (a.length !== b.length) {
    throw new Error(`dotProduct dimension mismatch: ${a.length} !== ${b.length}`);
  }
  let sum = 0;
  for (let i = 0; i < a.length; i++) {
    sum += a[i] * b[i];
  }
  return sum;
}

export function sha256(data: string | Buffer): string {
  return crypto.createHash('sha256').update(data).digest('hex');
}

export function timingSafeTokenEqual(expected: string, actual: string): boolean {
  const digestExpected = crypto.createHash('sha256').update(expected, 'utf8').digest();
  const digestActual = crypto.createHash('sha256').update(actual, 'utf8').digest();
  return crypto.timingSafeEqual(digestExpected, digestActual);
}

export function ensureDirSync(dirPath: string): void {
  if (!fs.existsSync(dirPath)) {
    fs.mkdirSync(dirPath, { recursive: true });
  }
}

export function atomicWriteFileSync(targetPath: string, data: string | Buffer): string {
  const dir = path.dirname(targetPath);
  ensureDirSync(dir);
  const tmpPath = `${targetPath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, data);
  fs.renameSync(tmpPath, targetPath);
  return sha256(data);
}

export const CHI2_CRITICAL_95 = 3.841;
export const CHI2_CRITICAL_99 = 6.635;

export function mcNemarChiSquare(discordantFavoringA: number, discordantFavoringB: number): number {
  if (
    !Number.isInteger(discordantFavoringA) ||
    !Number.isInteger(discordantFavoringB) ||
    discordantFavoringA < 0 ||
    discordantFavoringB < 0
  ) {
    throw new Error('McNemar discordant counts must be non-negative integers');
  }
  const discordant = discordantFavoringA + discordantFavoringB;
  if (discordant === 0) return 0;
  const diff = Math.abs(discordantFavoringA - discordantFavoringB) - 1;
  if (diff <= 0) return 0;
  return (diff * diff) / discordant;
}
