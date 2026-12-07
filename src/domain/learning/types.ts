import type { MarketType } from '../../core/configuration/config.ts';

export type ModelRole = 'CHAMPION' | 'CHALLENGER' | 'ARCHIVED';

export type RegimeType =
  | 'BULL_TREND'
  | 'BEAR_TREND'
  | 'SIDEWAYS_LOW_VOL'
  | 'HIGH_VOL_REGIME'
  | 'DRIFT_DETECTED';

export interface ModelRegistryEntry {
  modelVersion: string;
  symbol: string;
  marketType: MarketType;
  role: ModelRole;
  featureVersion: string;
  createdAtUtc: number;
  promotedAtUtc: number | null;
  totalSamplesTrained: number;
  checksumSha256: string;
  manifestPath: string;
  notes: string | null;
}

export interface LearningEvent {
  eventId: string;
  timestampUtc: number;
  symbol: string;
  marketType: MarketType;
  horizon: number;
  modelVersion: string;
  modelRole: 'CHAMPION' | 'CHALLENGER';
  predictionId: string;
  sampleWeight: number;
  lossBefore: number;
  lossAfter: number;
  samplesAfter: number;
}

export interface RegimeEvent {
  regimeId: string;
  timestampUtc: number;
  symbol: string;
  marketType: MarketType;
  regimeType: RegimeType;
  detector: 'PAGE_HINKLEY' | 'ADWIN' | 'VOLATILITY_RATIO';
  metricName: string;
  metricValue: number;
  thresholdValue: number;
  driftDetected: boolean;
  confidenceMultiplier: number;
  details: string;
}

export interface PerformanceMetrics {
  scopeLabel: string;
  sampleCount: number;
  directionalAccuracy: number;
  balancedAccuracy: number;
  macroPrecision: number;
  macroRecall: number;
  macroF1: number;
  brierScore: number;
  logLoss: number;
  calibrationError: number;
  maePrice: number;
  rmsePrice: number;
  maeReturn: number;
  maxDrawdown: number;
  feeAdjustedReturn: number;
  baselineMajorityAccuracy: number;
  baselinePersistenceAccuracy: number;
  highConfidenceThreshold: number;
  highConfidenceSampleCount: number;
  feeAdjustedReturnHighConfidence: number;
  highConfidenceMaxDrawdown: number;
}
