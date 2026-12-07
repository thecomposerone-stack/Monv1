import 'dotenv/config';
import express from 'express';
import fs from 'fs';
import path from 'path';
import { createServer as createViteServer } from 'vite';
import { PipelineOrchestrator } from './src/background/pipelineOrchestrator.ts';
import { createDefaultConfig, type MarketType } from './src/core/configuration/config.ts';
import type { LogLevel } from './src/core/logging/logger.ts';
import { timingSafeTokenEqual } from './src/core/utilities/math.ts';
import { buildProjectZipBuffer } from './src/core/utilities/zipArchive.ts';
import { FEATURE_NAMES, FEATURE_SCHEMA_VERSION } from './src/domain/features/types.ts';
import type { RegimeType } from './src/domain/learning/types.ts';
import type { UserDecisionType } from './src/domain/market/types.ts';
import { auditLookAheadBias } from './src/domain/validation/lookAheadAudit.ts';
import { MarketDriftAndRegimeMonitor } from './src/engine/drift_detection/driftDetector.ts';
import { MetricsCalculator } from './src/engine/evaluation/metricsCalculator.ts';
import { simulatePortfolio } from './src/engine/evaluation/portfolioSimulator.ts';

const PORT = Number(process.env.PORT ?? 3000);
const config = createDefaultConfig(process.cwd());
const orchestrator = new PipelineOrchestrator(config);

function parseSymbol(raw: unknown): string {
  const s = String(raw ?? 'BTCUSDT').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!config.symbols.includes(s)) {
    return config.symbols[0];
  }
  return s;
}

function parseMarketType(raw: unknown): MarketType {
  return String(raw ?? 'SPOT').toUpperCase() === 'FUTURES' ? 'FUTURES' : 'SPOT';
}

function parseIntParam(raw: unknown, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
}

function csvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  if (/[",\n\r]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

function asyncRoute(
  fn: (req: express.Request, res: express.Response, next: express.NextFunction) => Promise<void>
): express.RequestHandler {
  return (req, res, next) => {
    void fn(req, res, next).catch(next);
  };
}

function extractRequestToken(req: express.Request): string | undefined {
  const authHeader = req.header('authorization');
  if (authHeader && authHeader.toLowerCase().startsWith('bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) return token;
  }
  const legacyHeader = req.header('x-app-token')?.trim();
  return legacyHeader || undefined;
}

async function startServer() {
  await orchestrator.start();

  const app = express();
  app.use(express.json({ limit: '1mb' }));

  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    next();
  });

  const accessToken = process.env.APP_ACCESS_TOKEN?.trim() ?? '';

  // Unauthenticated status probe so the UI knows whether to display the inline sign-in modal
  app.get('/api/auth/status', (_req, res) => {
    res.json({ authRequired: accessToken.length > 0 });
  });

  if (!accessToken) {
    console.warn(
      '[SECURITY WARNING] APP_ACCESS_TOKEN is not set. Protected /api/* routes are open in preview/local mode. Set APP_ACCESS_TOKEN before deploying publicly.'
    );
  } else {
    app.use('/api', (req, res, next) => {
      const provided = extractRequestToken(req);
      if (provided && timingSafeTokenEqual(provided, accessToken)) {
        next();
        return;
      }
      res.status(401).json({ error: 'Unauthorized: missing or invalid access token' });
    });
  }

  app.get('/api/health', (_req, res) => {
    const integrity = orchestrator.sqlite.checkIntegrity();
    res.json({
      ok: integrity.ok,
      dbIntegrity: integrity.details,
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
      heapUsedMb: Math.round(process.memoryUsage().heapUsed / (1024 * 1024)),
      ws: orchestrator.ws.health,
      timestampUtc: Date.now(),
    });
  });

  app.get('/api/dashboard', asyncRoute(async (req, res) => {
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);

    const liveTicker = orchestrator.ws.getLiveTicker(symbol, marketType);
    const latestCandles = orchestrator.repo.getLatestCandles(symbol, marketType, 48);
    const latestClosed = latestCandles[latestCandles.length - 1] ?? null;

    let currentPrice: number | null = liveTicker?.lastPrice ?? latestClosed?.close ?? null;
    if (currentPrice === null) {
      try {
        const snap = await orchestrator.rest.fetchMarketSnapshot(symbol, marketType);
        currentPrice = snap.lastPrice;
      } catch {
        currentPrice = null;
      }
    }

    const pair = orchestrator.learningEngine.getOrLoadPairModels(symbol, marketType);
    const latestPredictions = orchestrator.repo.getLatestBatchPredictions(symbol, marketType, 'CHAMPION');
    const learningSummary = orchestrator.repo.getLearningSummary(symbol, marketType);
    const syncStates = orchestrator.repo.getAllSyncStates();
    const regimes = orchestrator.repo.getRegimeEvents(symbol, marketType, 5);
    const latestSnapshot = orchestrator.repo.getLatestFeatureSnapshot(
      symbol,
      marketType,
      FEATURE_SCHEMA_VERSION
    );

    const currentRegime: RegimeType = latestSnapshot
      ? new MarketDriftAndRegimeMonitor().classifyRegime({
          trendStrength: latestSnapshot.rawValues.trend_strength ?? 0,
          ewmaVolatility: latestSnapshot.ewmaVolatility,
          realizedVol24h: latestSnapshot.rawValues.realized_vol_24h ?? 0,
        })
      : 'SIDEWAYS_LOW_VOL';

    res.json({
      symbol,
      marketType,
      availableSymbols: config.symbols,
      currentPrice,
      liveTicker,
      latestClosedCandle: latestClosed,
      recentCandles: latestCandles,
      wsHealth: orchestrator.ws.health,
      modelInfo: {
        championVersion: pair.champion.modelVersion,
        challengerVersion: pair.challenger.modelVersion,
        championSamplesTrained: pair.champion.getTotalSamplesTrained(),
        challengerSamplesTrained: pair.challenger.getTotalSamplesTrained(),
        ewmaHourlyVolatility: pair.champion.volatility.getHourlyVolatility(),
        featureVersion: FEATURE_SCHEMA_VERSION,
      },
      latestPredictions,
      learningSummary,
      syncStates,
      currentRegime,
      recentDriftEvents: regimes,
      memoryRssMb: Math.round(process.memoryUsage().rss / (1024 * 1024)),
    });
  }));

  app.get('/api/predictions', (req, res) => {
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);
    const role = req.query.role === 'CHALLENGER' ? 'CHALLENGER' : 'CHAMPION';
    const limit = parseIntParam(req.query.limit, 120, 10, 500);

    const latestBatch = orchestrator.repo.getLatestBatchPredictions(symbol, marketType, role);
    const history = orchestrator.repo.getPredictionsWithOutcomes(symbol, marketType, role, limit);

    let inputSnapshot = null;
    if (latestBatch.length > 0) {
      inputSnapshot = orchestrator.repo.getFeatureSnapshotById(latestBatch[0].inputSnapshotId);
    }

    res.json({
      symbol,
      marketType,
      role,
      latestBatch,
      inputSnapshot,
      history,
    });
  });

  app.get('/api/learning', (req, res) => {
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);

    const summary = orchestrator.repo.getLearningSummary(symbol, marketType);
    const events = orchestrator.repo.getLearningEvents(symbol, marketType, 120);
    const driftEvents = orchestrator.repo.getRegimeEvents(symbol, marketType, 50);
    const pair = orchestrator.learningEngine.getOrLoadPairModels(symbol, marketType);
    const registry = orchestrator.repo.getModelsBySymbolMarket(symbol, marketType);

    res.json({
      symbol,
      marketType,
      summary,
      championVersion: pair.champion.modelVersion,
      challengerVersion: pair.challenger.modelVersion,
      championSamples: pair.champion.getTotalSamplesTrained(),
      challengerSamples: pair.challenger.getTotalSamplesTrained(),
      events,
      driftEvents,
      registry,
    });
  });

  app.get('/api/performance', (req, res) => {
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);
    const pair = orchestrator.learningEngine.getOrLoadPairModels(symbol, marketType);

    const champEvaluated = orchestrator.repo.getEvaluatedPredictionsChronological(
      symbol,
      marketType,
      pair.champion.modelVersion,
      2000
    );
    const chalEvaluated = orchestrator.repo.getEvaluatedPredictionsChronological(
      symbol,
      marketType,
      pair.challenger.modelVersion,
      2000
    );

    const overallChampion = MetricsCalculator.compute(
      'Champion Overall',
      champEvaluated,
      config.tradingCosts.feeRate,
      config.tradingCosts.slippageRate
    );
    const overallChallenger = MetricsCalculator.compute(
      'Challenger Overall',
      chalEvaluated,
      config.tradingCosts.feeRate,
      config.tradingCosts.slippageRate
    );

    const byHorizon = config.horizons.map((h) => {
      const ch = champEvaluated.filter((p) => p.horizon === h);
      const cl = chalEvaluated.filter((p) => p.horizon === h);
      return {
        horizon: h,
        champion: MetricsCalculator.compute(`H${h} Champion`, ch),
        challenger: MetricsCalculator.compute(`H${h} Challenger`, cl),
      };
    });

    const regimeBuckets: Record<string, typeof champEvaluated> = {
      BULL_TREND: [],
      BEAR_TREND: [],
      SIDEWAYS_LOW_VOL: [],
      HIGH_VOL_REGIME: [],
    };
    const monitor = new MarketDriftAndRegimeMonitor();
    const snapCache = new Map<string, ReturnType<typeof orchestrator.repo.getFeatureSnapshotById>>();
    for (const p of champEvaluated) {
      let snap = snapCache.get(p.inputSnapshotId);
      if (snap === undefined) {
        snap = orchestrator.repo.getFeatureSnapshotById(p.inputSnapshotId);
        snapCache.set(p.inputSnapshotId, snap);
      }
      if (snap) {
        const reg = monitor.classifyRegime({
          trendStrength: snap.rawValues.trend_strength ?? 0,
          ewmaVolatility: snap.ewmaVolatility,
          realizedVol24h: snap.rawValues.realized_vol_24h ?? 0,
        });
        if (regimeBuckets[reg]) regimeBuckets[reg].push(p);
      }
    }

    const byRegime = Object.entries(regimeBuckets).map(([regime, items]) => ({
      regime,
      metrics: MetricsCalculator.compute(regime, items),
    }));

    const evaluationHistory = orchestrator.repo.getModelEvaluations(symbol, marketType, 25);

    const spotPair = orchestrator.learningEngine.getOrLoadPairModels(symbol, 'SPOT');
    const futuresPair = orchestrator.learningEngine.getOrLoadPairModels(symbol, 'FUTURES');
    const spotEvals = orchestrator.repo.getEvaluatedPredictionsChronological(
      symbol,
      'SPOT',
      spotPair.champion.modelVersion,
      1000
    );
    const futuresEvals = orchestrator.repo.getEvaluatedPredictionsChronological(
      symbol,
      'FUTURES',
      futuresPair.champion.modelVersion,
      1000
    );

    const portfolioSimConfig = {
      feeRate: config.tradingCosts.feeRate,
      slippageRate: config.tradingCosts.slippageRate,
      maxConcurrentPositions: config.tradingCosts.maxConcurrentPositions,
      fundingRatePer8h: config.tradingCosts.fundingRatePer8h,
    };

    res.json({
      symbol,
      marketType,
      overallChampion,
      overallChallenger,
      byHorizon,
      byRegime,
      evaluationHistory,
      spotVsFutures: {
        spot: MetricsCalculator.compute(`${symbol} SPOT`, spotEvals),
        futures: MetricsCalculator.compute(`${symbol} FUTURES`, futuresEvals),
      },
      portfolioSimulation: {
        note:
          'Realistic backtest accounting for overlapping H1-H10 exposure and FUTURES funding. ' +
          'Funding is an approximate configured average, not each trade\'s real historical rate.',
        champion: simulatePortfolio(champEvaluated, portfolioSimConfig),
        challenger: simulatePortfolio(chalEvaluated, portfolioSimConfig),
      },
    });
  });

  app.get('/api/dataset', (req, res) => {
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);
    const offset = parseIntParam(req.query.offset, 0, 0, 100_000);
    const limit = parseIntParam(req.query.limit, 30, 10, 100);

    const stats = orchestrator.repo.getCandleStats(symbol, marketType);
    const syncStates = orchestrator.repo.getAllSyncStates();
    const candles = orchestrator.repo.getCandlesPaginated(symbol, marketType, offset, limit);
    const latestSnapshot = orchestrator.repo.getLatestFeatureSnapshot(
      symbol,
      marketType,
      FEATURE_SCHEMA_VERSION
    );

    const featureAvailability = FEATURE_NAMES.map((name) => ({
      name,
      available: latestSnapshot ? Boolean(latestSnapshot.availability[name]) : false,
      latestRawValue: latestSnapshot ? latestSnapshot.rawValues[name] : null,
    }));

    const targetHours = config.historicalTargetHours;
    const coveragePct = Math.min(100, (stats.count / targetHours) * 100);

    res.json({
      symbol,
      marketType,
      targetHours,
      preferredHours: config.historicalPreferredHours,
      coveragePct,
      stats,
      syncStates,
      candles,
      featureVersion: FEATURE_SCHEMA_VERSION,
      featureAvailability,
      syncInProgress: orchestrator.syncService.isSyncing(symbol, marketType),
    });
  });

  app.get('/api/decisions', (req, res) => {
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);
    const decisions = orchestrator.repo.getUserDecisions(symbol, marketType, 100);
    const analytics = orchestrator.userDecisionService.getAnalytics(symbol, marketType);
    const latestPredictions = orchestrator.repo.getLatestBatchPredictions(symbol, marketType, 'CHAMPION');

    res.json({
      symbol,
      marketType,
      decisions,
      analytics,
      latestPredictions,
    });
  });

  app.post('/api/decisions', (req, res) => {
    const predictionId = String(req.body?.predictionId ?? '');
    const rawDecision = String(req.body?.userDecision ?? '').toUpperCase();
    if (!['BUY', 'SELL', 'HOLD'].includes(rawDecision) || !predictionId) {
      res.status(400).json({ error: 'Valid predictionId and userDecision (BUY/SELL/HOLD) required' });
      return;
    }

    try {
      const hasPrice = req.body?.decisionPrice !== undefined && req.body?.decisionPrice !== null && req.body?.decisionPrice !== '';
      const parsedPrice = hasPrice ? Number(req.body.decisionPrice) : undefined;
      if (hasPrice && (!Number.isFinite(parsedPrice) || (parsedPrice ?? 0) <= 0)) {
        res.status(400).json({ error: 'decisionPrice must be a finite positive number' });
        return;
      }
      const record = orchestrator.userDecisionService.recordDecision({
        predictionId,
        userDecision: rawDecision as UserDecisionType,
        decisionPrice: parsedPrice,
      });
      res.json({ ok: true, decision: record });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : String(err) });
    }
  });

  app.get('/api/settings', (_req, res) => {
    const manifest = orchestrator.storage.readManifest();
    const recoveryCheckpoint = orchestrator.storage.readCheckpoint('recovery_state.json');
    const syncCheckpoint = orchestrator.storage.readCheckpoint('synchronization.json');
    const learningCheckpoint = orchestrator.storage.readCheckpoint('learning_state.json');

    res.json({
      config: {
        symbols: config.symbols,
        marketTypes: config.marketTypes,
        timeframe: config.timeframe,
        horizons: config.horizons,
        sidewaysReturnThreshold: config.sidewaysReturnThreshold,
        historicalTargetHours: config.historicalTargetHours,
        historicalPreferredHours: config.historicalPreferredHours,
        inMemoryCandleWindow: config.inMemoryCandleWindow,
        ftrl: config.ftrl,
        regression: config.regression,
        ewma: config.ewma,
        drift: config.drift,
        championChallenger: config.championChallenger,
        tradingCosts: config.tradingCosts,
      },
      manifest,
      checkpoints: {
        recoveryCheckpoint,
        syncCheckpoint,
        learningCheckpoint,
      },
      integrity: orchestrator.sqlite.checkIntegrity(),
    });
  });

  app.get('/api/logs', (req, res) => {
    const levelRaw = req.query.level ? String(req.query.level).toUpperCase() : undefined;
    const level =
      levelRaw && ['INFO', 'WARN', 'ERROR'].includes(levelRaw)
        ? (levelRaw as LogLevel)
        : undefined;
    const limit = parseIntParam(req.query.limit, 100, 10, 300);
    const logs = orchestrator.repo.getLogs(limit, level);
    res.json({ logs });
  });

  app.post('/api/pipeline/tick', asyncRoute(async (_req, res) => {
    const result = await orchestrator.runCycleTick();
    res.json({ ok: true, ...result });
  }));

  app.post('/api/sync/backfill', asyncRoute(async (req, res) => {
    const symbol = parseSymbol(req.body?.symbol ?? req.query.symbol);
    const marketType = parseMarketType(req.body?.marketType ?? req.query.marketType);
    const hours = parseIntParam(
      req.body?.hours ?? req.query.hours,
      config.historicalTargetHours,
      500,
      config.historicalPreferredHours
    );

    if (orchestrator.syncService.isSyncing(symbol, marketType)) {
      res.json({ started: false, message: 'Sync already in progress' });
      return;
    }

    void orchestrator.syncService.syncHistorical(symbol, marketType, hours);
    res.json({ started: true, symbol, marketType, targetHours: hours });
  }));

  app.post('/api/models/evaluate', (req, res) => {
    const symbol = parseSymbol(req.body?.symbol);
    const marketType = parseMarketType(req.body?.marketType);
    const autoAct = Boolean(req.body?.autoAct ?? true);
    const comparison = orchestrator.championChallenger.evaluateAndDecide(
      symbol,
      marketType,
      null,
      autoAct
    );
    res.json({ ok: true, comparison });
  });

  app.post('/api/models/rollback', (req, res) => {
    const symbol = parseSymbol(req.body?.symbol);
    const marketType = parseMarketType(req.body?.marketType);
    const reason = String(req.body?.reason ?? 'Manual rollback triggered by operator').slice(0, 200);
    const result = orchestrator.learningEngine.rollbackChampion(symbol, marketType, reason);
    if (!result) {
      res.status(400).json({ ok: false, error: 'No archived Champion version available for rollback' });
      return;
    }
    res.json({ ok: true, ...result });
  });

  app.post('/api/models/audit-lookahead', (req, res) => {
    const symbol = parseSymbol(req.body?.symbol);
    const marketType = parseMarketType(req.body?.marketType);
    const candles = orchestrator.repo.getLatestCandles(symbol, marketType, 260);
    const btcCandles =
      symbol === 'BTCUSDT'
        ? candles
        : orchestrator.repo.getLatestCandles('BTCUSDT', marketType, 260);
    const result = auditLookAheadBias(candles, btcCandles, symbol, marketType, config);
    res.json({ ok: result.passed, result });
  });

  app.post('/api/dataset/backup', (_req, res) => {
    const backupDir = path.join(config.paths.datasetsDir, 'backups');
    const backupPath = orchestrator.sqlite.createBackup(backupDir);
    res.json({ ok: true, fileName: path.basename(backupPath) });
  });

  app.get('/api/export/:kind', (req, res) => {
    const kind = req.params.kind;
    const symbol = parseSymbol(req.query.symbol);
    const marketType = parseMarketType(req.query.marketType);

    if (kind === 'predictions') {
      const items = orchestrator.repo.getPredictionsWithOutcomes(symbol, marketType, undefined, 1000);
      const header =
        'prediction_id,timestamp_utc,target_timestamp_utc,symbol,market_type,horizon,model_role,model_version,current_price,predicted_direction,p_up,p_down,p_sideways,predicted_return,predicted_price,lower_bound,upper_bound,confidence,status,actual_direction,actual_close_price,actual_log_return,brier_score,log_loss\n';
      const rows = items
        .map((p) =>
          [
            p.predictionId,
            new Date(p.timestampUtc).toISOString(),
            new Date(p.targetTimestampUtc).toISOString(),
            p.symbol,
            p.marketType,
            p.horizon,
            p.modelRole,
            p.modelVersion,
            p.currentPrice,
            p.predictedDirection,
            p.probabilityUp.toFixed(6),
            p.probabilityDown.toFixed(6),
            p.probabilitySideways.toFixed(6),
            p.predictedReturn.toFixed(6),
            p.predictedPrice.toFixed(4),
            p.lowerPredictionBound.toFixed(4),
            p.upperPredictionBound.toFixed(4),
            p.confidenceScore.toFixed(4),
            p.predictionStatus,
            p.outcome?.actualDirection ?? '',
            p.outcome?.actualClosePrice ?? '',
            p.outcome?.actualLogReturn.toFixed(6) ?? '',
            p.outcome?.brierScore.toFixed(6) ?? '',
            p.outcome?.logLoss.toFixed(6) ?? '',
          ]
            .map(csvCell)
            .join(',')
        )
        .join('\n');
      const csv = header + rows;
      const fname = `predictions_${symbol}_${marketType}_${Date.now()}.csv`;
      orchestrator.storage.writeExport('predictions', fname, csv);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.send(csv);
      return;
    }

    if (kind === 'datasets') {
      const candles = orchestrator.repo.getCandlesPaginated(symbol, marketType, 0, 500);
      const header =
        'timestamp_utc,symbol,market_type,open,high,low,close,volume,quote_volume,trade_count,taker_buy_volume,open_interest,funding_rate,long_short_ratio,liquidation_data,flags\n';
      const rows = candles
        .map((c) =>
          [
            new Date(c.timestampUtc).toISOString(),
            c.symbol,
            c.marketType,
            c.open,
            c.high,
            c.low,
            c.close,
            c.volume,
            c.quoteVolume,
            c.tradeCount,
            c.takerBuyVolume,
            c.openInterest ?? '',
            c.fundingRate ?? '',
            c.longShortRatio ?? '',
            c.liquidationData ?? '',
            c.dataQualityFlags.join('|'),
          ]
            .map(csvCell)
            .join(',')
        )
        .join('\n');
      const csv = header + rows;
      const fname = `dataset_${symbol}_${marketType}_${Date.now()}.csv`;
      orchestrator.storage.writeExport('datasets', fname, csv);
      res.setHeader('Content-Type', 'text/csv');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.send(csv);
      return;
    }

    if (kind === 'performance') {
      const pair = orchestrator.learningEngine.getOrLoadPairModels(symbol, marketType);
      const evals = orchestrator.repo.getEvaluatedPredictionsChronological(
        symbol,
        marketType,
        pair.champion.modelVersion,
        2000
      );
      const summary = MetricsCalculator.compute(
        `${symbol} ${marketType}`,
        evals,
        config.tradingCosts.feeRate,
        config.tradingCosts.slippageRate
      );
      const portfolioSimulation = simulatePortfolio(evals, {
        feeRate: config.tradingCosts.feeRate,
        slippageRate: config.tradingCosts.slippageRate,
        maxConcurrentPositions: config.tradingCosts.maxConcurrentPositions,
        fundingRatePer8h: config.tradingCosts.fundingRatePer8h,
      });
      const jsonStr = JSON.stringify(
        { exportedAtUtc: Date.now(), summary, portfolioSimulation },
        null,
        2
      );
      const fname = `performance_${symbol}_${marketType}_${Date.now()}.json`;
      orchestrator.storage.writeExport('performance', fname, jsonStr);
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.send(jsonStr);
      return;
    }

    if (kind === 'project') {
      const { buffer } = buildProjectZipBuffer(process.cwd());
      const fname = 'adaptive-candle-prediction-engine.zip';
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', `attachment; filename="${fname}"`);
      res.setHeader('Content-Length', String(buffer.length));
      res.send(buffer);
      return;
    }

    res.status(404).json({ error: 'Unknown export type' });
  });

  app.use('/api', (err: unknown, _req: express.Request, res: express.Response, _next: express.NextFunction) => {
    const message = err instanceof Error ? err.message : 'Internal server error';
    res.status(500).json({ error: message });
  });

  if (process.env.NODE_ENV === 'production' && fs.existsSync(path.resolve(process.cwd(), 'dist'))) {
    app.use(express.static(path.resolve(process.cwd(), 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(process.cwd(), 'dist', 'index.html'));
    });
  } else {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  }

  const host = '0.0.0.0';
  const server = app.listen(PORT, host, () => {
    console.log(`Adaptive Candle Prediction Engine running on http://${host}:${PORT}`);
  });

  const shutdown = () => {
    server.close(() => {
      orchestrator.stop();
      process.exit(0);
    });
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

startServer().catch((err) => {
  console.error('Fatal server startup error:', err);
  process.exit(1);
});
