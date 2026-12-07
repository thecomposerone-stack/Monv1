import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { PipelineOrchestrator } from '../src/background/pipelineOrchestrator.ts';
import { createDefaultConfig, type EngineConfig } from '../src/core/configuration/config.ts';
import { HOUR_MS } from '../src/core/time/timeUtils.ts';
import { SqliteDatabase } from '../src/data/database/sqliteDb.ts';
import { MarketRepository } from '../src/data/repository/marketRepository.ts';
import { FileStorageManager } from '../src/data/synchronization/fileStorageManager.ts';
import { FeatureEngineer, RunningNormalizationStats } from '../src/domain/features/featureEngineer.ts';
import { FEATURE_NAMES } from '../src/domain/features/types.ts';
import { OnlineLearningEngine } from '../src/domain/learning/onlineLearningEngine.ts';
import type { MarketCandle } from '../src/domain/market/types.ts';
import { OutcomeMonitor } from '../src/domain/prediction/outcomeMonitor.ts';
import { UserDecisionService } from '../src/domain/risk/userDecisionService.ts';
import { ChampionChallengerService } from '../src/domain/validation/championChallengerService.ts';
import { auditLookAheadBias } from '../src/domain/validation/lookAheadAudit.ts';

let tmpDir: string;
let config: EngineConfig;
let spotCandles: MarketCandle[] = [];
let futuresCandles: MarketCandle[] = [];

function makeSyntheticCandles(marketType: 'SPOT' | 'FUTURES', count = 340): MarketCandle[] {
  const baseTs = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - count * HOUR_MS;
  let previous = 60000;
  return Array.from({ length: count }, (_, i) => {
    const change =
      0.0008 * Math.sin(i / 4) + 0.00035 * Math.cos(i / 11) + ((i % 13) - 6) * 0.000025;
    const close = previous * (1 + change);
    const open = previous;
    const volume = 10 + (i % 17);
    const candle: MarketCandle = {
      timestampUtc: baseTs + i * HOUR_MS,
      symbol: 'BTCUSDT',
      marketType,
      open,
      high: Math.max(open, close) * 1.0015,
      low: Math.min(open, close) * 0.9985,
      close,
      volume,
      quoteVolume: close * volume,
      tradeCount: 100 + (i % 31),
      takerBuyVolume: volume * (0.45 + (i % 7) * 0.01),
      takerBuyQuoteVolume: close * volume * 0.5,
      openInterest: marketType === 'FUTURES' ? 100000 + i * 10 : null,
      fundingRate: marketType === 'FUTURES' ? 0.0001 * Math.sin(i / 20) : null,
      longShortRatio: marketType === 'FUTURES' ? 1 + 0.1 * Math.sin(i / 13) : null,
      liquidationData: marketType === 'FUTURES' ? 1000 + i : null,
      dataQualityFlags: [marketType === 'SPOT' ? 'SPOT_OK' : 'FUTURES_OK'],
    };
    previous = close;
    return candle;
  });
}

before(async () => {
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'acpe-test-'));
  config = createDefaultConfig(tmpDir);
  spotCandles = makeSyntheticCandles('SPOT');
  futuresCandles = makeSyntheticCandles('FUTURES');
});

after(() => {
  if (tmpDir && fs.existsSync(tmpDir)) {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('1. Local Spot & Futures candle fixtures are contiguous and structurally valid', () => {
  assert.ok(spotCandles.length >= 300);
  assert.ok(futuresCandles.length >= 300);
  for (const candles of [spotCandles, futuresCandles]) {
    for (let i = 1; i < candles.length; i++) {
      assert.equal(candles[i].timestampUtc - candles[i - 1].timestampUtc, HOUR_MS);
      assert.ok(candles[i].high >= candles[i].low);
      assert.ok(candles[i].low <= Math.min(candles[i].open, candles[i].close));
      assert.ok(candles[i].high >= Math.max(candles[i].open, candles[i].close));
    }
  }
});

test('2. Missing data & unavailable feature handling does not fabricate predictions', () => {
  const engineer = new FeatureEngineer(config.ewma.lambda);
  const norm = new RunningNormalizationStats(FEATURE_NAMES.length);

  const shortSnap = engineer.computeLatestSnapshot({
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    symbolCandles: spotCandles.slice(0, 50),
    normalizer: norm,
  });
  assert.equal(shortSnap.isValidForPrediction, false);

  const withGap = [...spotCandles.slice(0, 230)];
  withGap.splice(220, 1);
  const gapSnap = engineer.computeLatestSnapshot({
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    symbolCandles: withGap,
    normalizer: norm,
  });
  assert.equal(gapSnap.isValidForPrediction, false);

  const validSpotSnap = engineer.computeLatestSnapshot({
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    symbolCandles: spotCandles.slice(0, 230),
    normalizer: norm,
  });
  assert.equal(validSpotSnap.isValidForPrediction, true);
  assert.equal(validSpotSnap.availability.open_interest_log, false);
  assert.equal(validSpotSnap.availability.funding_rate, false);
});

test('3. Look-ahead bias detector confirms strict causality on deterministic local data', () => {
  const audit = auditLookAheadBias(spotCandles, spotCandles, 'BTCUSDT', 'SPOT', config);
  assert.equal(audit.passed, true, audit.details);
  assert.equal(audit.maxFeatureDiff, 0);
});

test('4. End-to-end SQLite immutability, single normalizer update per snapshot, chronological tail query, duplicate prevention, rollback, and recovery', () => {
  const testDir = fs.mkdtempSync(path.join(tmpDir, 'e2e-'));
  const cfg = createDefaultConfig(testDir);
  const db = new SqliteDatabase(cfg.paths.dbPath);
  const repo = new MarketRepository(db);
  const storage = new FileStorageManager(cfg);

  repo.upsertCandlesBatch(spotCandles);
  const engineer = new FeatureEngineer(cfg.ewma.lambda);
  const learning = new OnlineLearningEngine(cfg, repo, storage);
  const decisionSvc = new UserDecisionService(cfg, repo);
  const outcomeMon = new OutcomeMonitor(cfg, repo, learning, decisionSvc);
  const ccSvc = new ChampionChallengerService(cfg, repo, learning);

  const pair = learning.getOrLoadPairModels('BTCUSDT', 'SPOT');
  let distinctSnapshotsTrained = 0;
  for (let i = 210; i < 270; i++) {
    const origin = spotCandles[i];
    outcomeMon.evaluateReadyOutcomes(origin.timestampUtc);

    const snap = engineer.computeLatestSnapshot({
      symbol: 'BTCUSDT',
      marketType: 'SPOT',
      symbolCandles: spotCandles.slice(0, i + 1),
      btcCandles: spotCandles.slice(0, i + 1),
      normalizer: pair.normalizer,
    });
    repo.saveFeatureSnapshot(snap);

    const champBatch = pair.champion.generateForecasts({
      snapshot: snap,
      currentPrice: origin.close,
      confidenceMultiplier: 1.0,
    });
    const chalBatch = pair.challenger.generateForecasts({
      snapshot: snap,
      currentPrice: origin.close,
      confidenceMultiplier: 1.0,
    });
    assert.equal(champBatch.length, 10, 'Must generate 10 independent horizons H1-H10');
    repo.insertPredictionsImmutable([...champBatch, ...chalBatch]);
    distinctSnapshotsTrained++;
  }

  const evalRes = outcomeMon.evaluateReadyOutcomes(spotCandles[285].timestampUtc);
  assert.ok(evalRes.evaluatedCount > 0, 'Outcomes should be evaluated');

  // Verify normalizer updated strictly at most once per unique snapshot (never 20x for H1..H10 x 2 roles)
  assert.ok(
    Math.max(...pair.normalizer.count) <= distinctSnapshotsTrained,
    `Normalizer count (${Math.max(...pair.normalizer.count)}) must never exceed unique snapshots (${distinctSnapshotsTrained})`
  );

  // Verify getEvaluatedPredictionsChronological returns the LATEST window chronologically (not the oldest)
  const latest10 = repo.getEvaluatedPredictionsChronological(
    'BTCUSDT',
    'SPOT',
    pair.champion.modelVersion,
    10
  );
  assert.equal(latest10.length, 10);
  for (let k = 1; k < latest10.length; k++) {
    assert.ok(latest10[k].targetTimestampUtc >= latest10[k - 1].targetTimestampUtc);
  }
  const allEval = repo.getEvaluatedPredictionsChronological(
    'BTCUSDT',
    'SPOT',
    pair.champion.modelVersion,
    5000
  );
  assert.equal(
    latest10[latest10.length - 1].predictionId,
    allEval[allEval.length - 1].predictionId,
    'Smaller limit must return the most recent evaluated tail, not truncated oldest rows'
  );

  // Verify immutability trigger rejects modifying core prediction fields
  const samplePred = repo.getPredictionsWithOutcomes('BTCUSDT', 'SPOT', 'CHAMPION', 1)[0];
  assert.throws(() => {
    db.db
      .prepare('UPDATE prediction_records SET predicted_price = 1.0 WHERE prediction_id = ?')
      .run(samplePred.predictionId);
  }, /immutable/i);

  // Verify duplicate training prevention
  const beforeUpdateCount = repo.getLearningSummary('BTCUSDT', 'SPOT').modelUpdateCount;
  const dupRes = outcomeMon.evaluateReadyOutcomes(spotCandles[285].timestampUtc);
  assert.equal(dupRes.trainedUpdates, 0);
  assert.equal(repo.getLearningSummary('BTCUSDT', 'SPOT').modelUpdateCount, beforeUpdateCount);

  // User decision isolation check
  const latestPending = repo.getLatestBatchPredictions('BTCUSDT', 'SPOT', 'CHAMPION')[0];
  const dec = decisionSvc.recordDecision({
    predictionId: latestPending.predictionId,
    userDecision: 'BUY',
  });
  assert.equal(dec.userDecision, 'BUY');

  // Champion promotion & rollback persistence across DB/process restart
  const promo = learning.promoteChallenger('BTCUSDT', 'SPOT', 'Test promotion');
  assert.ok(promo.newChampionVersion !== promo.oldChampionVersion);

  const comp = ccSvc.evaluateAndDecide('BTCUSDT', 'SPOT', null, false);
  assert.ok(comp.evaluationId.length > 0);

  const rb = learning.rollbackChampion('BTCUSDT', 'SPOT', 'Test rollback');
  assert.ok(rb !== null, 'Rollback should restore archived Champion');

  learning.persistAll('BTCUSDT', 'SPOT');
  db.close();

  const dbReopened = new SqliteDatabase(cfg.paths.dbPath);
  const repoReopened = new MarketRepository(dbReopened);
  const learningReopened = new OnlineLearningEngine(cfg, repoReopened, storage);
  const restoredPair = learningReopened.getOrLoadPairModels('BTCUSDT', 'SPOT');
  assert.equal(restoredPair.champion.modelVersion, rb!.restoredVersion);
  assert.equal(dbReopened.checkIntegrity().ok, true);
  dbReopened.close();
});

test('5. Orchestrator walk-forward warmup executes cleanly on local Spot + Futures fixtures', () => {
  const orchDir = fs.mkdtempSync(path.join(tmpDir, 'orch-'));
  const cfg = createDefaultConfig(orchDir);
  const orch = new PipelineOrchestrator(cfg);
  orch.repo.upsertCandlesBatch(spotCandles);
  orch.repo.upsertCandlesBatch(futuresCandles);

  const spotWarm = orch.runChronologicalWalkForwardWarmup('BTCUSDT', 'SPOT', 60);
  const futWarm = orch.runChronologicalWalkForwardWarmup('BTCUSDT', 'FUTURES', 60);

  assert.ok(spotWarm.generated >= 500);
  assert.ok(spotWarm.evaluated > 400);
  assert.ok(futWarm.generated >= 500);
  assert.ok(futWarm.evaluated > 400);

  orch.sqlite.close();
});

test('6. Database automatically recovers from corruption using valid backup', () => {
  const recDir = fs.mkdtempSync(path.join(tmpDir, 'recover-'));
  const cfg = createDefaultConfig(recDir);
  const db1 = new SqliteDatabase(cfg.paths.dbPath);
  const repo1 = new MarketRepository(db1);
  repo1.upsertCandlesBatch(spotCandles.slice(0, 10));
  db1.createBackup(path.join(cfg.paths.datasetsDir, 'backups'));
  db1.close();

  fs.writeFileSync(cfg.paths.dbPath, 'CORRUPTED_NON_SQLITE_BYTES_000000');

  const dbRecovered = new SqliteDatabase(cfg.paths.dbPath);
  assert.equal(dbRecovered.checkIntegrity().ok, true);
  const repoRecovered = new MarketRepository(dbRecovered);
  const restored = repoRecovered.getLatestCandles('BTCUSDT', 'SPOT', 20);
  assert.equal(restored.length, 10, 'Backup data should be restored cleanly');
  dbRecovered.close();
});

test('7. Calibrator state persists across DB reopen and cloneAs preserves calibration history', () => {
  const calDir = fs.mkdtempSync(path.join(tmpDir, 'cal-persist-'));
  const cfg = createDefaultConfig(calDir);
  const db = new SqliteDatabase(cfg.paths.dbPath);
  const repo = new MarketRepository(db);
  const storage = new FileStorageManager(cfg);
  repo.upsertCandlesBatch(spotCandles);

  const engineer = new FeatureEngineer(cfg.ewma.lambda);
  const learning = new OnlineLearningEngine(cfg, repo, storage);
  const decisionSvc = new UserDecisionService(cfg, repo);
  const outcomeMon = new OutcomeMonitor(cfg, repo, learning, decisionSvc);

  const pair = learning.getOrLoadPairModels('BTCUSDT', 'SPOT');
  for (let i = 210; i < 245; i++) {
    outcomeMon.evaluateReadyOutcomes(spotCandles[i].timestampUtc);
    const snap = engineer.computeLatestSnapshot({
      symbol: 'BTCUSDT',
      marketType: 'SPOT',
      symbolCandles: spotCandles.slice(0, i + 1),
      normalizer: pair.normalizer,
    });
    repo.saveFeatureSnapshot(snap);
    const preds = [
      ...pair.champion.generateForecasts({
        snapshot: snap,
        currentPrice: spotCandles[i].close,
        confidenceMultiplier: 1.0,
      }),
      ...pair.challenger.generateForecasts({
        snapshot: snap,
        currentPrice: spotCandles[i].close,
        confidenceMultiplier: 1.0,
      }),
    ];
    repo.insertPredictionsImmutable(preds);
  }
  outcomeMon.evaluateReadyOutcomes(spotCandles[260].timestampUtc);

  const h1CalSerializedBefore = pair.champion.horizons.get(1)!.calibrator.serialize();
  const calCountBefore = h1CalSerializedBefore.binCounts.reduce((a, b) => a + b, 0);
  assert.ok(calCountBefore > 0, 'Calibrator should record evaluated samples');

  const cloned = pair.champion.cloneAs('clone_v2', 'CHALLENGER');
  assert.deepEqual(cloned.horizons.get(1)!.calibrator.serialize(), h1CalSerializedBefore);

  learning.persistAll('BTCUSDT', 'SPOT');
  db.close();

  const dbReopened = new SqliteDatabase(cfg.paths.dbPath);
  const repoReopened = new MarketRepository(dbReopened);
  const learningReopened = new OnlineLearningEngine(cfg, repoReopened, storage);
  const restored = learningReopened.getOrLoadPairModels('BTCUSDT', 'SPOT');
  assert.deepEqual(
    restored.champion.horizons.get(1)!.calibrator.serialize(),
    h1CalSerializedBefore,
    'Calibrator state must survive SQLite save/reload'
  );
  dbReopened.close();
});

test('8. Reentrant SQLite transactions, log pruning, batched lookups, and invalid decision guards', () => {
  const txDir = fs.mkdtempSync(path.join(tmpDir, 'tx-guard-'));
  const cfg = createDefaultConfig(txDir);
  const db = new SqliteDatabase(cfg.paths.dbPath);
  const repo = new MarketRepository(db);

  // Nested transaction commits on outer exit
  db.withTransaction(() => {
    repo.upsertCandlesBatch(spotCandles.slice(0, 5));
    db.withTransaction(() => {
      repo.upsertCandlesBatch(spotCandles.slice(5, 8));
    });
  });
  assert.equal(repo.getLatestCandles('BTCUSDT', 'SPOT', 20).length, 8);

  // Nested transaction failure rolls back the entire outer transaction
  assert.throws(() => {
    db.withTransaction(() => {
      repo.upsertCandlesBatch(spotCandles.slice(8, 10));
      db.withTransaction(() => {
        throw new Error('simulated inner failure');
      });
    });
  }, /simulated inner failure/);
  assert.equal(repo.getLatestCandles('BTCUSDT', 'SPOT', 20).length, 8);

  // Log pruning retains most recent N rows
  for (let i = 0; i < 15; i++) {
    repo.writeLog({
      timestampUtc: Date.now() + i,
      level: 'INFO',
      module: 'TestScope',
      message: `msg-${i}`,
      detailsJson: null,
    });
  }
  const pruned = repo.pruneOldLogs(5);
  assert.equal(pruned, 10);
  assert.equal(repo.getLogs(50).length, 5);

  // Decision guard rejects INVALIDATED_BY_DATA_QUALITY and non-positive prices
  repo.upsertCandlesBatch(spotCandles.slice(0, 220));
  const learning = new OnlineLearningEngine(cfg, repo, new FileStorageManager(cfg));
  const engineer = new FeatureEngineer(cfg.ewma.lambda);
  const pair = learning.getOrLoadPairModels('BTCUSDT', 'SPOT');
  const snap = engineer.computeLatestSnapshot({
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    symbolCandles: spotCandles.slice(0, 220),
    normalizer: pair.normalizer,
  });
  repo.saveFeatureSnapshot(snap);
  const preds = pair.champion.generateForecasts({
    snapshot: snap,
    currentPrice: spotCandles[219].close,
    confidenceMultiplier: 1.0,
  });
  repo.insertPredictionsImmutable(preds);

  const byIdMap = repo.getPredictionsByIds([preds[0].predictionId, preds[1].predictionId]);
  assert.equal(byIdMap.size, 2);
  assert.equal(repo.getEvaluatedPredictionById(preds[0].predictionId), null);

  const decisionSvc = new UserDecisionService(cfg, repo);
  assert.throws(
    () =>
      decisionSvc.recordDecision({
        predictionId: preds[0].predictionId,
        userDecision: 'BUY',
        decisionPrice: -10,
      }),
    /finite positive/i
  );

  db.db
    .prepare(
      "UPDATE prediction_records SET prediction_status = 'INVALIDATED_BY_DATA_QUALITY' WHERE prediction_id = ?"
    )
    .run(preds[0].predictionId);
  assert.throws(
    () =>
      decisionSvc.recordDecision({
        predictionId: preds[0].predictionId,
        userDecision: 'BUY',
      }),
    /invalidated/i
  );

  db.close();
});

