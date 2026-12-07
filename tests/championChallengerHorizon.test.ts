import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CHI2_CRITICAL_95 } from '../src/core/utilities/math.ts';
import type { PredictionWithOutcome } from '../src/domain/prediction/types.ts';
import {
  alignByTimestampAndHorizon,
  pairedMcNemar,
} from '../src/domain/validation/championChallengerService.ts';

function item(
  horizon: number,
  timestampUtc: number,
  directionalCorrect: boolean
): PredictionWithOutcome {
  return {
    predictionId: `p-${horizon}-${timestampUtc}`,
    timestampUtc,
    targetTimestampUtc: timestampUtc + horizon * 3_600_000,
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    timeframe: '1h',
    currentPrice: 100,
    modelVersion: 'test_v1',
    modelRole: 'CHAMPION',
    featureVersion: 'v1',
    inputSnapshotId: `s-${horizon}-${timestampUtc}`,
    horizon,
    predictedDirection: 'UP',
    probabilityUp: 0.7,
    probabilityDown: 0.15,
    probabilitySideways: 0.15,
    predictedReturn: 0.001,
    predictedPrice: 100.1,
    lowerPredictionBound: 99,
    upperPredictionBound: 101,
    confidenceScore: 0.7,
    predictionStatus: 'COMPLETED',
    createdAtUtc: timestampUtc,
    outcome: {
      outcomeId: `o-${horizon}-${timestampUtc}`,
      predictionId: `p-${horizon}-${timestampUtc}`,
      symbol: 'BTCUSDT',
      marketType: 'SPOT',
      horizon,
      targetTimestampUtc: timestampUtc + horizon * 3_600_000,
      actualClosePrice: 100,
      actualLogReturn: 0,
      actualPctReturn: 0,
      actualDirection: 'UP',
      directionalCorrect,
      priceError: 0,
      absPriceError: 0,
      returnError: 0,
      brierScore: directionalCorrect ? 0.1 : 0.6,
      logLoss: directionalCorrect ? 0.3 : 1.2,
      evaluatedAtUtc: timestampUtc + horizon * 3_600_000,
    },
  };
}

test('alignByTimestampAndHorizon: only pairs identical (timestamp, horizon), never cross-horizon', () => {
  const champ = [item(1, 1000, true), item(9, 1000, true)];
  const chal = [item(1, 1000, false), item(9, 2000, false)];
  const { alignedChamp, alignedChal } = alignByTimestampAndHorizon(champ, chal);
  assert.equal(alignedChamp.length, 1);
  assert.equal(alignedChal.length, 1);
  assert.equal(alignedChamp[0].horizon, 1);
});

test('per-horizon McNemar: a pooled "Challenger wins" result can hide a significant H9 loss', () => {
  const champEarlyHorizons: PredictionWithOutcome[] = [];
  const chalEarlyHorizons: PredictionWithOutcome[] = [];
  let t = 0;
  for (let h = 1; h <= 8; h++) {
    for (let i = 0; i < 40; i++) {
      t += 1;
      const champCorrect = i % 5 === 0;
      const chalCorrect = i % 5 !== 1;
      champEarlyHorizons.push(item(h, t, champCorrect));
      chalEarlyHorizons.push(item(h, t, chalCorrect));
    }
  }

  const champH9: PredictionWithOutcome[] = [];
  const chalH9: PredictionWithOutcome[] = [];
  for (let i = 0; i < 40; i++) {
    t += 1;
    const champCorrect = i % 5 !== 1;
    const chalCorrect = i % 5 === 0;
    champH9.push(item(9, t, champCorrect));
    chalH9.push(item(9, t, chalCorrect));
  }

  const pooledAligned = alignByTimestampAndHorizon(
    [...champEarlyHorizons, ...champH9],
    [...chalEarlyHorizons, ...chalH9]
  );
  const pooledStat = pairedMcNemar(pooledAligned.alignedChamp, pooledAligned.alignedChal);
  assert.ok(pooledStat.challengerWinsDisagreement > pooledStat.championWinsDisagreement);
  assert.ok(pooledStat.mcNemarStat >= CHI2_CRITICAL_95);

  const h9Aligned = alignByTimestampAndHorizon(champH9, chalH9);
  const h9Stat = pairedMcNemar(h9Aligned.alignedChamp, h9Aligned.alignedChal);
  assert.ok(h9Stat.championWinsDisagreement > h9Stat.challengerWinsDisagreement);
  assert.ok(h9Stat.mcNemarStat >= CHI2_CRITICAL_95);
});
