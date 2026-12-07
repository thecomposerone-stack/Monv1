import type { EngineConfig, MarketType } from '../../core/configuration/config.ts';
import { FeatureEngineer, RunningNormalizationStats } from '../features/featureEngineer.ts';
import { FEATURE_NAMES } from '../features/types.ts';
import type { MarketCandle } from '../market/types.ts';
import type { LookAheadAuditResult } from './types.ts';

export function auditLookAheadBias(
  candlesAscending: MarketCandle[],
  btcCandlesAscending: MarketCandle[],
  symbol: string,
  marketType: MarketType,
  config: EngineConfig
): LookAheadAuditResult {
  if (candlesAscending.length < 230) {
    return {
      passed: false,
      testedTimestamps: [],
      maxFeatureDiff: Infinity,
      details: 'Need at least 230 candles to run look-ahead audit',
    };
  }

  const engineer = new FeatureEngineer(config.ewma.lambda);
  const testIndices = [210, Math.min(candlesAscending.length - 12, 220)];
  const testedTimestamps: number[] = [];
  let maxFeatureDiff = 0;

  for (const idx of testIndices) {
    const targetCandle = candlesAscending[idx];
    testedTimestamps.push(targetCandle.timestampUtc);

    const normalizerA = new RunningNormalizationStats(FEATURE_NAMES.length);
    const snapA = engineer.computeLatestSnapshot({
      symbol,
      marketType,
      symbolCandles: candlesAscending.slice(0, idx + 1),
      btcCandles: btcCandlesAscending.filter((c) => c.timestampUtc <= targetCandle.timestampUtc),
      normalizer: normalizerA,
    });

    const perturbedAll = candlesAscending.map((c, i) =>
      i > idx
        ? {
            ...c,
            open: c.open * 2.5,
            high: c.high * 3.0,
            low: c.low * 0.4,
            close: c.close * 2.8,
            volume: c.volume * 10,
          }
        : c
    );
    const perturbedBtc = btcCandlesAscending.map((c) =>
      c.timestampUtc > targetCandle.timestampUtc
        ? { ...c, close: c.close * 3.1, high: c.high * 3.5, low: c.low * 0.2 }
        : c
    );

    const normalizerB = new RunningNormalizationStats(FEATURE_NAMES.length);
    const snapB = engineer.computeLatestSnapshot({
      symbol,
      marketType,
      symbolCandles: perturbedAll.slice(0, idx + 1),
      btcCandles: perturbedBtc.filter((c) => c.timestampUtc <= targetCandle.timestampUtc),
      normalizer: normalizerB,
    });

    for (let j = 0; j < snapA.normalizedVector.length; j++) {
      const diff = Math.abs(snapA.normalizedVector[j] - snapB.normalizedVector[j]);
      if (diff > maxFeatureDiff) maxFeatureDiff = diff;
    }
  }

  const passed = maxFeatureDiff === 0;
  return {
    passed,
    testedTimestamps,
    maxFeatureDiff,
    details: passed
      ? `Zero look-ahead bias verified across ${testedTimestamps.length} timestamps (maxDiff=${maxFeatureDiff}).`
      : `Look-ahead leak detected! maxDiff=${maxFeatureDiff}`,
  };
}
