import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHI2_CRITICAL_95, CHI2_CRITICAL_99, mcNemarChiSquare } from '../src/core/utilities/math.ts';
import type { PredictionWithOutcome } from '../src/domain/prediction/types.ts';
import { OnlineProbabilityCalibrator } from '../src/engine/calibration/calibrator.ts';
import { MetricsCalculator } from '../src/engine/evaluation/metricsCalculator.ts';

test('mcNemarChiSquare: no discordant pairs => 0 (no evidence either way)', () => {
  assert.equal(mcNemarChiSquare(0, 0), 0);
});

test('mcNemarChiSquare: small, roughly balanced disagreement is NOT significant', () => {
  const stat = mcNemarChiSquare(9, 12);
  assert.ok(stat < CHI2_CRITICAL_95, `expected ${stat} < ${CHI2_CRITICAL_95}`);
});

test('mcNemarChiSquare: lopsided disagreement IS significant at p<0.05 and p<0.01', () => {
  const stat = mcNemarChiSquare(10, 40);
  assert.ok(stat > CHI2_CRITICAL_95, `expected ${stat} > ${CHI2_CRITICAL_95}`);
  assert.ok(stat > CHI2_CRITICAL_99, `expected ${stat} > ${CHI2_CRITICAL_99}`);
});

test('mcNemarChiSquare: this is exactly what stops a 30-sample fluke from promoting a Challenger', () => {
  const stat = mcNemarChiSquare(2, 4);
  assert.ok(stat < CHI2_CRITICAL_95, 'a 2-vs-4 split must NOT clear the significance bar');
});

function makeItem(params: {
  predictedDirection: 'UP' | 'DOWN' | 'SIDEWAYS';
  confidenceScore: number;
  directionalCorrect: boolean;
  actualPctReturn: number;
  timestampUtc: number;
}): PredictionWithOutcome {
  const { predictedDirection, confidenceScore, directionalCorrect, actualPctReturn, timestampUtc } = params;
  return {
    predictionId: `p-${timestampUtc}`,
    timestampUtc,
    targetTimestampUtc: timestampUtc + 3_600_000,
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    timeframe: '1h',
    currentPrice: 100,
    modelVersion: 'test_v1',
    modelRole: 'CHAMPION',
    featureVersion: 'v1',
    inputSnapshotId: `s-${timestampUtc}`,
    horizon: 1,
    predictedDirection,
    probabilityUp: predictedDirection === 'UP' ? 0.7 : 0.15,
    probabilityDown: predictedDirection === 'DOWN' ? 0.7 : 0.15,
    probabilitySideways: predictedDirection === 'SIDEWAYS' ? 0.7 : 0.15,
    predictedReturn: 0.001,
    predictedPrice: 100.1,
    lowerPredictionBound: 99,
    upperPredictionBound: 101,
    confidenceScore,
    predictionStatus: 'COMPLETED',
    createdAtUtc: timestampUtc,
    outcome: {
      outcomeId: `o-${timestampUtc}`,
      predictionId: `p-${timestampUtc}`,
      symbol: 'BTCUSDT',
      marketType: 'SPOT',
      horizon: 1,
      targetTimestampUtc: timestampUtc + 3_600_000,
      actualClosePrice: 100 * (1 + actualPctReturn),
      actualLogReturn: Math.log(1 + actualPctReturn),
      actualPctReturn,
      actualDirection: actualPctReturn > 0.002 ? 'UP' : actualPctReturn < -0.002 ? 'DOWN' : 'SIDEWAYS',
      directionalCorrect,
      priceError: 0,
      absPriceError: 0,
      returnError: 0,
      brierScore: directionalCorrect ? 0.1 : 0.6,
      logLoss: directionalCorrect ? 0.3 : 1.2,
      evaluatedAtUtc: timestampUtc + 3_600_000,
    },
  };
}

test('MetricsCalculator: high-confidence equity curve only trades high-confidence signals', () => {
  const items: PredictionWithOutcome[] = [
    makeItem({ predictedDirection: 'UP', confidenceScore: 0.3, directionalCorrect: false, actualPctReturn: -0.05, timestampUtc: 1 }),
    makeItem({ predictedDirection: 'UP', confidenceScore: 0.8, directionalCorrect: true, actualPctReturn: 0.01, timestampUtc: 2 }),
  ];

  const metrics = MetricsCalculator.compute('Test', items, 0.001, 0.0002, 0.6);

  assert.equal(metrics.sampleCount, 2, 'both predictions count toward overall sample count');
  assert.equal(metrics.highConfidenceSampleCount, 1, 'only the 0.8-confidence prediction clears the 0.6 threshold');
  assert.ok(
    metrics.feeAdjustedReturnHighConfidence > metrics.feeAdjustedReturn,
    'excluding the losing low-confidence trade should look better than including it'
  );
});

test('MetricsCalculator: empty input returns well-formed zeroed metrics including new fields', () => {
  const metrics = MetricsCalculator.compute('Empty', []);
  assert.equal(metrics.sampleCount, 0);
  assert.equal(metrics.highConfidenceSampleCount, 0);
  assert.equal(metrics.feeAdjustedReturnHighConfidence, 0);
});

test('MetricsCalculator: persistence baseline tracks same-horizon outcomes without cross-horizon leakage', () => {
  const H = 3_600_000;
  const t0 = 1_700_000_000_000;
  const makeHorizonItem = (ts: number, horizon: number, actualPctReturn: number): PredictionWithOutcome => {
    const base = makeItem({
      predictedDirection: 'UP',
      confidenceScore: 0.7,
      directionalCorrect: true,
      actualPctReturn,
      timestampUtc: ts,
    });
    return {
      ...base,
      predictionId: `p-${ts}-H${horizon}`,
      horizon,
      targetTimestampUtc: ts + horizon * H,
      outcome: {
        ...base.outcome!,
        outcomeId: `o-${ts}-H${horizon}`,
        predictionId: `p-${ts}-H${horizon}`,
        horizon,
        targetTimestampUtc: ts + horizon * H,
      },
    };
  };

  // H1 is consistently UP; H2 is consistently DOWN.
  // Mixing horizons would give 0% persistence; per-horizon tracking must give 100%.
  const items: PredictionWithOutcome[] = [
    makeHorizonItem(t0, 1, 0.02),
    makeHorizonItem(t0, 2, -0.02),
    makeHorizonItem(t0 + 2 * H, 1, 0.02),
    makeHorizonItem(t0 + 3 * H, 2, -0.02),
    makeHorizonItem(t0 + 4 * H, 1, 0.02),
    makeHorizonItem(t0 + 6 * H, 2, -0.02),
  ];

  const metrics = MetricsCalculator.compute('PerHorizonPersistence', items);
  assert.equal(metrics.baselinePersistenceAccuracy, 1);
});

test('OnlineProbabilityCalibrator: clamps non-finite/out-of-range inputs and preserves state via serialize/clone', () => {
  const cal = new OnlineProbabilityCalibrator();
  cal.update({ up: Number.NaN, down: 1.5, sideways: -0.5 }, 'DOWN');
  cal.update({ up: 0.8, down: 0.1, sideways: 0.1 }, 'UP');

  const serialized = cal.serialize();
  const cloned = cal.clone();
  const restored = new OnlineProbabilityCalibrator(serialized);

  assert.deepEqual(cloned.serialize(), serialized);
  assert.deepEqual(restored.serialize(), serialized);
  assert.ok(Number.isFinite(restored.getExpectedCalibrationError()));
  assert.equal(serialized.binCounts.reduce((a, b) => a + b, 0), 5);
});

