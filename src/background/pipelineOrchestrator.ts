import type { EngineConfig, MarketType } from '../core/configuration/config.ts';
import { logger } from '../core/logging/logger.ts';
import { floorToHourUtc, HOUR_MS } from '../core/time/timeUtils.ts';
import { BinanceRestClient } from '../data/binance/binanceRestClient.ts';
import { BinanceWsManager } from '../data/binance/binanceWsManager.ts';
import { SqliteDatabase } from '../data/database/sqliteDb.ts';
import { HistoricalSyncService, type SyncProgress } from '../data/historical/historicalSyncService.ts';
import { MarketRepository } from '../data/repository/marketRepository.ts';
import { FileStorageManager } from '../data/synchronization/fileStorageManager.ts';
import { FeatureEngineer } from '../domain/features/featureEngineer.ts';
import { FEATURE_SCHEMA_VERSION } from '../domain/features/types.ts';
import { OnlineLearningEngine } from '../domain/learning/onlineLearningEngine.ts';
import type { MarketCandle } from '../domain/market/types.ts';
import { OutcomeMonitor } from '../domain/prediction/outcomeMonitor.ts';
import { UserDecisionService } from '../domain/risk/userDecisionService.ts';
import { ChampionChallengerService } from '../domain/validation/championChallengerService.ts';
import { MarketDriftAndRegimeMonitor } from '../engine/drift_detection/driftDetector.ts';

export class PipelineOrchestrator {
  public readonly config: EngineConfig;
  public readonly sqlite: SqliteDatabase;
  public readonly repo: MarketRepository;
  public readonly storage: FileStorageManager;
  public readonly rest: BinanceRestClient;
  public readonly ws: BinanceWsManager;
  public readonly syncService: HistoricalSyncService;
  public readonly featureEngineer: FeatureEngineer;
  public readonly learningEngine: OnlineLearningEngine;
  public readonly userDecisionService: UserDecisionService;
  public readonly outcomeMonitor: OutcomeMonitor;
  public readonly championChallenger: ChampionChallengerService;

  private readonly driftMonitors = new Map<string, MarketDriftAndRegimeMonitor>();
  private schedulerTimer: NodeJS.Timeout | null = null;
  private isTickRunning = false;
  private backgroundSyncRunning = false;
  private started = false;
  private lastAutoBackupUtc = 0;
  private static readonly AUTO_BACKUP_INTERVAL_MS = 6 * HOUR_MS;

  constructor(config: EngineConfig) {
    this.config = config;
    this.sqlite = new SqliteDatabase(config.paths.dbPath);
    this.repo = new MarketRepository(this.sqlite);
    logger.attachSink(this.repo);

    this.storage = new FileStorageManager(config);
    this.rest = new BinanceRestClient();
    this.syncService = new HistoricalSyncService(config, this.rest, this.repo, this.storage);
    this.featureEngineer = new FeatureEngineer(config.ewma.lambda);
    this.learningEngine = new OnlineLearningEngine(config, this.repo, this.storage);
    this.userDecisionService = new UserDecisionService(config, this.repo);
    this.outcomeMonitor = new OutcomeMonitor(
      config,
      this.repo,
      this.learningEngine,
      this.userDecisionService
    );
    this.championChallenger = new ChampionChallengerService(
      config,
      this.repo,
      this.learningEngine
    );

    this.ws = new BinanceWsManager(config.symbols, {
      onClosedCandle: (candle) => {
        this.handleClosedLiveCandle(candle);
      },
      onLivePrice: () => {
        // Live prices cached inside WsManager
      },
      onReconnectNeededRecovery: (marketType) => {
        void this.recoverAfterReconnect(marketType);
      },
    });
  }

  private getDriftMonitor(symbol: string, marketType: MarketType): MarketDriftAndRegimeMonitor {
    const key = `${symbol}:${marketType}`;
    let mon = this.driftMonitors.get(key);
    if (!mon) {
      mon = new MarketDriftAndRegimeMonitor(this.config.drift);
      this.driftMonitors.set(key, mon);
    }
    return mon;
  }

  public async start(): Promise<void> {
    if (this.started) return;
    this.started = true;

    const integrity = this.sqlite.checkIntegrity();
    logger.info('Pipeline', `SQLite integrity check: ${integrity.details}`);

    this.ws.start();
    void this.bootstrapAndRecover();

    this.schedulerTimer = setInterval(() => {
      void this.runCycleTick();
    }, 60_000);
  }

  public stop(): void {
    this.started = false;
    if (this.schedulerTimer) {
      clearInterval(this.schedulerTimer);
      this.schedulerTimer = null;
    }
    this.ws.stop();
    for (const sym of this.config.symbols) {
      for (const mkt of this.config.marketTypes) {
        this.learningEngine.persistAll(sym, mkt);
      }
    }
    this.storage.saveCheckpoint('recovery_state.json', {
      stoppedAtUtc: Date.now(),
      cleanShutdown: true,
    });
    this.sqlite.close();
  }

  private async bootstrapAndRecover(): Promise<void> {
    try {
      this.storage.saveCheckpoint('recovery_state.json', {
        startedAtUtc: Date.now(),
        cleanShutdown: false,
      });

      for (const sym of this.config.symbols) {
        for (const mkt of this.config.marketTypes) {
          const stats = this.repo.getCandleStats(sym, mkt);
          if (stats.count < 300) {
            await this.syncService.catchUpRecent(sym, mkt, 500);
          } else {
            await this.syncService.catchUpRecent(sym, mkt, 48);
          }
        }
      }

      for (const sym of this.config.symbols) {
        for (const mkt of this.config.marketTypes) {
          const existingPreds = this.repo.getPredictionsWithOutcomes(sym, mkt, 'CHAMPION', 5);
          if (existingPreds.length === 0) {
            this.runChronologicalWalkForwardWarmup(sym, mkt, 72);
            await new Promise((r) => setImmediate(r));
          }
        }
      }

      await this.runCycleTick();
      void this.ensureTwoYearHistoricalCoverage();
    } catch (err) {
      logger.error('Pipeline', 'Bootstrap recovery failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  public async ensureTwoYearHistoricalCoverage(
    targetHours = this.config.historicalTargetHours
  ): Promise<SyncProgress[]> {
    if (this.backgroundSyncRunning) return [];
    this.backgroundSyncRunning = true;
    const results: SyncProgress[] = [];
    try {
      for (const sym of this.config.symbols) {
        for (const mkt of this.config.marketTypes) {
          const stats = this.repo.getCandleStats(sym, mkt);
          if (stats.count < targetHours * 0.95 || stats.missingGaps > 0) {
            const res = await this.syncService.syncHistorical(sym, mkt, targetHours);
            results.push(res);
          }
        }
      }
    } finally {
      this.backgroundSyncRunning = false;
    }
    return results;
  }

  private async recoverAfterReconnect(marketType: MarketType): Promise<void> {
    logger.info('Pipeline', `Recovering missed candles via REST after ${marketType} WS reconnect`);
    for (const sym of this.config.symbols) {
      try {
        await this.syncService.catchUpRecent(sym, marketType, 24);
      } catch (err) {
        logger.warn('Pipeline', `Reconnect catch-up error for ${sym} ${marketType}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }
    await this.runCycleTick();
  }

  private handleClosedLiveCandle(candle: MarketCandle): void {
    void this.ingestAndProcessLiveCandle(candle);
  }

  private async ingestAndProcessLiveCandle(candle: MarketCandle): Promise<void> {
    if (candle.marketType === 'FUTURES') {
      try {
        const metrics = await this.rest.fetchFuturesMetricsMap({
          symbol: candle.symbol,
          startTime: candle.timestampUtc - 8 * HOUR_MS,
          endTime: candle.timestampUtc + HOUR_MS - 1,
          limit: 24,
        });
        const oi = metrics.openInterestByHour.get(candle.timestampUtc) ?? null;
        const ls = metrics.longShortByHour.get(candle.timestampUtc) ?? null;
        let funding = metrics.fundingByHour.get(candle.timestampUtc) ?? null;
        if (funding === null) {
          const latestFundingTs = Array.from(metrics.fundingByHour.keys()).sort((a, b) => b - a)[0];
          if (latestFundingTs !== undefined) {
            funding = metrics.fundingByHour.get(latestFundingTs) ?? null;
          }
        }
        let resolvedOi = oi;
        if (resolvedOi === null || funding === null) {
          const snap = await this.rest.fetchMarketSnapshot(candle.symbol, 'FUTURES');
          if (resolvedOi === null) resolvedOi = snap.openInterest;
          if (funding === null) funding = snap.fundingRate;
        }
        candle.openInterest = resolvedOi;
        candle.fundingRate = funding;
        candle.longShortRatio = ls;
        candle.dataQualityFlags = ['FUTURES_OK'];
        if (candle.openInterest === null) candle.dataQualityFlags.push('OPEN_INTEREST_UNAVAILABLE');
        if (candle.fundingRate === null) candle.dataQualityFlags.push('FUNDING_UNAVAILABLE');
        if (candle.longShortRatio === null) candle.dataQualityFlags.push('LS_RATIO_UNAVAILABLE');
      } catch (err) {
        logger.warn('Pipeline', `Live Futures enrichment failed for ${candle.symbol}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    }

    this.repo.upsertCandlesBatch([candle]);
    logger.info(
      'Pipeline',
      `Ingested closed 1h candle ${candle.symbol} ${candle.marketType} @ ${new Date(candle.timestampUtc).toISOString()} close=${candle.close}`
    );
    await this.runCycleTick();
  }

  public async runCycleTick(): Promise<{
    predictionsGenerated: number;
    outcomesEvaluated: number;
    modelUpdates: number;
  }> {
    if (this.isTickRunning) {
      return { predictionsGenerated: 0, outcomesEvaluated: 0, modelUpdates: 0 };
    }
    this.isTickRunning = true;
    let predictionsGenerated = 0;
    let outcomesEvaluated = 0;
    let modelUpdates = 0;

    try {
      const latestClosedOpenHour = floorToHourUtc(Date.now()) - HOUR_MS;
      this.maybeRunAutoBackup();

      const evalRes = this.outcomeMonitor.evaluateReadyOutcomes(latestClosedOpenHour);
      outcomesEvaluated += evalRes.evaluatedCount;
      modelUpdates += evalRes.trainedUpdates;

      for (const sym of this.config.symbols) {
        for (const mkt of this.config.marketTypes) {
          const candles = this.repo.getLatestCandles(
            sym,
            mkt,
            this.config.inMemoryCandleWindow,
            latestClosedOpenHour
          );
          if (candles.length < 201) continue;

          const latestCandle = candles[candles.length - 1];
          const btcCandles =
            sym === 'BTCUSDT'
              ? candles
              : this.repo.getLatestCandles(
                  'BTCUSDT',
                  mkt,
                  this.config.inMemoryCandleWindow,
                  latestCandle.timestampUtc
                );

          const pair = this.learningEngine.getOrLoadPairModels(sym, mkt);
          const existingSnap = this.repo.getFeatureSnapshotAt(
            sym,
            mkt,
            latestCandle.timestampUtc,
            FEATURE_SCHEMA_VERSION
          );

          const snapshot =
            existingSnap ??
            this.featureEngineer.computeLatestSnapshot({
              symbol: sym,
              marketType: mkt,
              symbolCandles: candles,
              btcCandles,
              normalizer: pair.normalizer,
            });

          if (!existingSnap) {
            this.repo.saveFeatureSnapshot(snapshot);
          }

          if (!snapshot.isValidForPrediction) {
            logger.warn(
              'Pipeline',
              `Skipped prediction for ${sym} ${mkt} @ ${new Date(latestCandle.timestampUtc).toISOString()}: ${snapshot.validationReason}`
            );
            continue;
          }

          const driftMon = this.getDriftMonitor(sym, mkt);
          const prevClose = candles[candles.length - 2].close;
          const hourlyRet = Math.log(latestCandle.close / Math.max(1e-12, prevClose));
          pair.champion.volatility.update(hourlyRet, latestCandle.timestampUtc);
          pair.challenger.volatility.update(hourlyRet, latestCandle.timestampUtc);

          const recentEvaluated = this.repo.getEvaluatedPredictionsChronological(
            sym,
            mkt,
            pair.champion.modelVersion,
            10
          );
          const latestBrier =
            recentEvaluated.length > 0
              ? recentEvaluated[recentEvaluated.length - 1].outcome?.brierScore ?? null
              : null;

          const regimeEvent = driftMon.evaluateObservation({
            timestampUtc: latestCandle.timestampUtc,
            symbol: sym,
            marketType: mkt,
            hourlyLogReturn: hourlyRet,
            ewmaVolatility: pair.champion.volatility.getHourlyVolatility(),
            predictionBrierError: latestBrier,
            trendStrength: snapshot.rawValues.trend_strength ?? 0,
            realizedVol24h: snapshot.rawValues.realized_vol_24h ?? 0,
          });

          if (regimeEvent) {
            this.repo.insertRegimeEvent(regimeEvent);
            logger.warn('DriftMonitor', regimeEvent.details);
            this.championChallenger.evaluateAndDecide(sym, mkt, null, true);
          }

          const confMult = driftMon.getConfidenceMultiplier();
          const champBatch = pair.champion.generateForecasts({
            snapshot,
            currentPrice: latestCandle.close,
            confidenceMultiplier: confMult,
          });
          const chalBatch = pair.challenger.generateForecasts({
            snapshot,
            currentPrice: latestCandle.close,
            confidenceMultiplier: confMult,
          });

          const existingBatch = this.repo.getLatestBatchPredictions(sym, mkt, 'CHAMPION');
          const alreadyPredictedThisHour =
            existingBatch.length > 0 && existingBatch[0].timestampUtc === latestCandle.timestampUtc;

          if (!alreadyPredictedThisHour && champBatch.length > 0) {
            this.repo.insertPredictionsImmutable([...champBatch, ...chalBatch]);
            predictionsGenerated += champBatch.length + chalBatch.length;
          }

          if (evalRes.trainedUpdates > 0) {
            this.championChallenger.evaluateAndDecide(sym, mkt, null, true);
          }
        }
      }

      this.storage.saveCheckpoint('recovery_state.json', {
        lastTickUtc: Date.now(),
        latestClosedOpenHour,
        predictionsGenerated,
        outcomesEvaluated,
      });
    } catch (err) {
      logger.error('Pipeline', 'Cycle tick failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    } finally {
      this.isTickRunning = false;
    }

    return { predictionsGenerated, outcomesEvaluated, modelUpdates };
  }

  private maybeRunAutoBackup(): void {
    const now = Date.now();
    if (now - this.lastAutoBackupUtc < PipelineOrchestrator.AUTO_BACKUP_INTERVAL_MS) return;
    this.lastAutoBackupUtc = now;
    try {
      const pruned = this.repo.pruneOldLogs(10_000);
      if (pruned > 0) {
        logger.info('Pipeline', `Pruned ${pruned} old application log entries`);
      }
      const backupDir = `${this.config.paths.datasetsDir}/backups`;
      const backupPath = this.sqlite.createBackup(backupDir);
      logger.info('Pipeline', `Automatic scheduled SQLite backup created at ${backupPath}`);
    } catch (err) {
      logger.error('Pipeline', 'Automatic scheduled SQLite backup failed', {
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }

  public runChronologicalWalkForwardWarmup(
    symbol: string,
    marketType: MarketType,
    windowHours = 240
  ): { generated: number; evaluated: number } {
    const needed = 205 + windowHours;
    const candles = this.repo.getLatestCandles(symbol, marketType, needed);
    if (candles.length < 220) {
      return { generated: 0, evaluated: 0 };
    }

    const btcAll =
      symbol === 'BTCUSDT'
        ? candles
        : this.repo.getLatestCandles('BTCUSDT', marketType, needed);

    const pair = this.learningEngine.getOrLoadPairModels(symbol, marketType);
    const driftMon = this.getDriftMonitor(symbol, marketType);
    let generated = 0;
    let evaluated = 0;

    this.sqlite.withTransaction(() => {
      for (let i = 205; i < candles.length; i++) {
        const origin = candles[i];

        const evalRes = this.outcomeMonitor.evaluateReadyOutcomes(origin.timestampUtc, {
          deferPersist: true,
        });
        evaluated += evalRes.evaluatedCount;

        const sliceStart = Math.max(0, i - this.config.inMemoryCandleWindow + 1);
        const historyWindow = candles.slice(sliceStart, i + 1);
        const btcWindow = btcAll.filter(
          (c) => c.timestampUtc >= historyWindow[0].timestampUtc && c.timestampUtc <= origin.timestampUtc
        );

        const snapshot = this.featureEngineer.computeLatestSnapshot({
          symbol,
          marketType,
          symbolCandles: historyWindow,
          btcCandles: btcWindow,
          normalizer: pair.normalizer,
        });

        if (!snapshot.isValidForPrediction) continue;
        this.repo.saveFeatureSnapshot(snapshot);

        const prevClose = candles[i - 1].close;
        const hourlyRet = Math.log(origin.close / Math.max(1e-12, prevClose));
        pair.champion.volatility.update(hourlyRet, origin.timestampUtc);
        pair.challenger.volatility.update(hourlyRet, origin.timestampUtc);

        const regimeEvent = driftMon.evaluateObservation({
          timestampUtc: origin.timestampUtc,
          symbol,
          marketType,
          hourlyLogReturn: hourlyRet,
          ewmaVolatility: pair.champion.volatility.getHourlyVolatility(),
          predictionBrierError: null,
          trendStrength: snapshot.rawValues.trend_strength ?? 0,
          realizedVol24h: snapshot.rawValues.realized_vol_24h ?? 0,
        });
        if (regimeEvent) {
          this.repo.insertRegimeEvent(regimeEvent);
        }

        const confMult = driftMon.getConfidenceMultiplier();
        const champBatch = pair.champion.generateForecasts({
          snapshot,
          currentPrice: origin.close,
          confidenceMultiplier: confMult,
        });
        const chalBatch = pair.challenger.generateForecasts({
          snapshot,
          currentPrice: origin.close,
          confidenceMultiplier: confMult,
        });
        this.repo.insertPredictionsImmutable([...champBatch, ...chalBatch]);
        generated += champBatch.length + chalBatch.length;
      }

      const finalEval = this.outcomeMonitor.evaluateReadyOutcomes(
        candles[candles.length - 1].timestampUtc,
        { deferPersist: true }
      );
      evaluated += finalEval.evaluatedCount;
      this.learningEngine.persistAll(symbol, marketType);
      this.championChallenger.evaluateAndDecide(symbol, marketType, null, false);
    });

    logger.info(
      'WalkForwardWarmup',
      `Completed leak-free walk-forward on ${symbol} ${marketType}: generated=${generated}, evaluated=${evaluated}`
    );
    return { generated, evaluated };
  }
}
