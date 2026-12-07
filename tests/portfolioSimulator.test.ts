import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { PredictionWithOutcome } from '../src/domain/prediction/types.ts';
import { simulatePortfolio } from '../src/engine/evaluation/portfolioSimulator.ts';

function pos(
  horizon: number,
  openUtc: number,
  direction: 'UP' | 'DOWN',
  actualPctReturn: number,
  marketType: 'SPOT' | 'FUTURES' = 'SPOT'
): PredictionWithOutcome {
  const closeUtc = openUtc + horizon * 3_600_000;
  return {
    predictionId: `p-${horizon}-${openUtc}`,
    timestampUtc: openUtc,
    targetTimestampUtc: closeUtc,
    symbol: 'BTCUSDT',
    marketType,
    timeframe: '1h',
    currentPrice: 100,
    modelVersion: 'v1',
    modelRole: 'CHAMPION',
    featureVersion: 'v1',
    inputSnapshotId: `s-${horizon}-${openUtc}`,
    horizon,
    predictedDirection: direction,
    probabilityUp: direction === 'UP' ? 0.7 : 0.3,
    probabilityDown: direction === 'DOWN' ? 0.7 : 0.3,
    probabilitySideways: 0,
    predictedReturn: 0,
    predictedPrice: 100,
    lowerPredictionBound: 99,
    upperPredictionBound: 101,
    confidenceScore: 0.7,
    predictionStatus: 'COMPLETED',
    createdAtUtc: openUtc,
    outcome: {
      outcomeId: `o-${horizon}-${openUtc}`,
      predictionId: `p-${horizon}-${openUtc}`,
      symbol: 'BTCUSDT',
      marketType,
      horizon,
      targetTimestampUtc: closeUtc,
      actualClosePrice: 100 * (1 + actualPctReturn),
      actualLogReturn: Math.log(1 + actualPctReturn),
      actualPctReturn,
      actualDirection: actualPctReturn >= 0 ? 'UP' : 'DOWN',
      directionalCorrect: true,
      priceError: 0,
      absPriceError: 0,
      returnError: 0,
      brierScore: 0.1,
      logLoss: 0.3,
      evaluatedAtUtc: closeUtc,
    },
  };
}

test('simulatePortfolio: rejects signals beyond maxConcurrentPositions instead of silently stacking unlimited exposure', () => {
  const items: PredictionWithOutcome[] = [];
  for (let i = 0; i < 10; i++) {
    items.push(pos(10, i * 3_600_000, 'UP', 0.005));
  }

  const result = simulatePortfolio(items, {
    feeRate: 0.0005,
    slippageRate: 0.0002,
    maxConcurrentPositions: 5,
  });

  assert.equal(result.sampleCount, 10);
  assert.ok(result.rejectedForExposureCount > 0);
  assert.ok(result.maxConcurrentPositionsObserved <= 5);
  assert.equal(result.tradedCount + result.rejectedForExposureCount, result.sampleCount);
});

test('simulatePortfolio: unlimited concurrency (cap >= sample count) accepts every signal', () => {
  const items: PredictionWithOutcome[] = [
    pos(1, 0, 'UP', 0.01),
    pos(1, 3_600_000, 'UP', 0.01),
    pos(1, 7_200_000, 'UP', 0.01),
  ];
  const result = simulatePortfolio(items, {
    feeRate: 0.0005,
    slippageRate: 0.0002,
    maxConcurrentPositions: 10,
  });
  assert.equal(result.rejectedForExposureCount, 0);
  assert.equal(result.tradedCount, 3);
});

test('simulatePortfolio: fees/slippage reduce a winning streak return', () => {
  const items: PredictionWithOutcome[] = [
    pos(1, 0, 'UP', 0.01),
    pos(1, 3_600_000, 'UP', 0.01),
  ];
  const withCosts = simulatePortfolio(items, {
    feeRate: 0.001,
    slippageRate: 0.0005,
    maxConcurrentPositions: 2,
    positionSizeFraction: 1,
  });
  const zeroCost = simulatePortfolio(items, {
    feeRate: 0,
    slippageRate: 0,
    maxConcurrentPositions: 2,
    positionSizeFraction: 1,
  });
  assert.ok(withCosts.finalEquity < zeroCost.finalEquity);
  assert.ok(withCosts.totalFeesAndSlippage > 0);
});

test('simulatePortfolio: FUTURES funding cost accrues for held positions and is zero for SPOT', () => {
  const futuresItem = pos(1, 0, 'UP', 0.0, 'FUTURES');
  futuresItem.targetTimestampUtc = 24 * 3_600_000;
  futuresItem.outcome!.targetTimestampUtc = 24 * 3_600_000;

  const spotItem = pos(1, 0, 'UP', 0.0, 'SPOT');
  spotItem.targetTimestampUtc = 24 * 3_600_000;
  spotItem.outcome!.targetTimestampUtc = 24 * 3_600_000;

  const futuresResult = simulatePortfolio([futuresItem], {
    feeRate: 0,
    slippageRate: 0,
    maxConcurrentPositions: 1,
    positionSizeFraction: 1,
    fundingRatePer8h: 0.0001,
  });
  const spotResult = simulatePortfolio([spotItem], {
    feeRate: 0,
    slippageRate: 0,
    maxConcurrentPositions: 1,
    positionSizeFraction: 1,
    fundingRatePer8h: 0.0001,
  });

  assert.ok(Math.abs(futuresResult.totalFundingCost - 3 * 0.0001) < 1e-9);
  assert.equal(spotResult.totalFundingCost, 0);
});
