import type { MarketType } from '../../core/configuration/config.ts';
import type { PerformanceMetrics } from '../learning/types.ts';

export interface ChampionChallengerComparison {
  evaluationId: string;
  timestampUtc: number;
  symbol: string;
  marketType: MarketType;
  horizon: number | null;
  championVersion: string;
  challengerVersion: string;
  windowStartUtc: number;
  windowEndUtc: number;
  sampleCount: number;
  championMetrics: PerformanceMetrics;
  challengerMetrics: PerformanceMetrics;
  decision: 'PROMOTED' | 'REJECTED' | 'HOLD_INSUFFICIENT_DATA' | 'ROLLED_BACK';
  reason: string;
}

export interface LookAheadAuditResult {
  passed: boolean;
  testedTimestamps: number[];
  maxFeatureDiff: number;
  details: string;
}
