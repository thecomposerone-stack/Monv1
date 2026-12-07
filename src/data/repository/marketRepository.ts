import type { MarketType } from '../../core/configuration/config.ts';
import type { LogLevel, LogSink } from '../../core/logging/logger.ts';
import { HOUR_MS } from '../../core/time/timeUtils.ts';
import type { FeatureName, FeatureSnapshot } from '../../domain/features/types.ts';
import type {
  LearningEvent,
  ModelRegistryEntry,
  ModelRole,
  RegimeEvent,
} from '../../domain/learning/types.ts';
import type {
  DataQualityFlag,
  DirectionClass,
  MarketCandle,
  PredictionStatus,
  SyncState,
  UserDecisionType,
} from '../../domain/market/types.ts';
import type {
  PredictionOutcome,
  PredictionRecord,
  PredictionWithOutcome,
} from '../../domain/prediction/types.ts';
import type { UserDecisionRecord } from '../../domain/risk/types.ts';
import type { ChampionChallengerComparison } from '../../domain/validation/types.ts';
import { SqliteDatabase } from '../database/sqliteDb.ts';

export class MarketRepository implements LogSink {
  private readonly sqlite: SqliteDatabase;

  constructor(sqlite: SqliteDatabase) {
    this.sqlite = sqlite;
  }

  public writeLog(entry: {
    timestampUtc: number;
    level: LogLevel;
    module: string;
    message: string;
    detailsJson: string | null;
  }): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO application_logs (timestamp_utc, level, module, message, details_json)
         VALUES (?, ?, ?, ?, ?)`
      )
      .run(entry.timestampUtc, entry.level, entry.module, entry.message, entry.detailsJson);
  }

  public getLogs(limit = 100, level?: LogLevel): Array<{
    id: number;
    timestampUtc: number;
    level: LogLevel;
    module: string;
    message: string;
    detailsJson: string | null;
  }> {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const sql = level
      ? `SELECT id, timestamp_utc, level, module, message, details_json FROM application_logs WHERE level = ? ORDER BY id DESC LIMIT ?`
      : `SELECT id, timestamp_utc, level, module, message, details_json FROM application_logs ORDER BY id DESC LIMIT ?`;
    const rows = (level
      ? this.sqlite.db.prepare(sql).all(level, safeLimit)
      : this.sqlite.db.prepare(sql).all(safeLimit)) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      id: Number(r.id),
      timestampUtc: Number(r.timestamp_utc),
      level: String(r.level) as LogLevel,
      module: String(r.module),
      message: String(r.message),
      detailsJson: r.details_json ? String(r.details_json) : null,
    }));
  }

  public pruneOldLogs(maxRows = 10_000): number {
    const safeKeep = Math.max(1, Math.floor(maxRows));
    const res = this.sqlite.db
      .prepare(
        `DELETE FROM application_logs
         WHERE id <= COALESCE(
           (SELECT id FROM application_logs ORDER BY id DESC LIMIT 1 OFFSET ?),
           -1
         )`
      )
      .run(safeKeep);
    return Number(res.changes);
  }

  public upsertCandlesBatch(candles: MarketCandle[]): void {
    if (candles.length === 0) return;
    const stmt = this.sqlite.db.prepare(`
      INSERT INTO market_candles (
        timestamp_utc, symbol, market_type, open, high, low, close,
        volume, quote_volume, trade_count, taker_buy_volume, taker_buy_quote_volume,
        open_interest, funding_rate, long_short_ratio, liquidation_data, data_quality_flags
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(symbol, market_type, timestamp_utc) DO UPDATE SET
        open = excluded.open,
        high = excluded.high,
        low = excluded.low,
        close = excluded.close,
        volume = excluded.volume,
        quote_volume = excluded.quote_volume,
        trade_count = excluded.trade_count,
        taker_buy_volume = excluded.taker_buy_volume,
        taker_buy_quote_volume = excluded.taker_buy_quote_volume,
        open_interest = COALESCE(excluded.open_interest, market_candles.open_interest),
        funding_rate = COALESCE(excluded.funding_rate, market_candles.funding_rate),
        long_short_ratio = COALESCE(excluded.long_short_ratio, market_candles.long_short_ratio),
        liquidation_data = COALESCE(excluded.liquidation_data, market_candles.liquidation_data),
        data_quality_flags = excluded.data_quality_flags
    `);

    this.sqlite.withTransaction(() => {
      for (const c of candles) {
        stmt.run(
          c.timestampUtc,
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
          c.takerBuyQuoteVolume,
          c.openInterest,
          c.fundingRate,
          c.longShortRatio,
          c.liquidationData,
          JSON.stringify(c.dataQualityFlags)
        );
      }
    });
  }

  public getCandleByTimestamp(
    symbol: string,
    marketType: MarketType,
    timestampUtc: number
  ): MarketCandle | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM market_candles WHERE symbol = ? AND market_type = ? AND timestamp_utc = ?`
      )
      .get(symbol, marketType, timestampUtc) as Record<string, unknown> | undefined;
    return row ? this.mapCandleRow(row) : null;
  }

  public getLatestCandles(
    symbol: string,
    marketType: MarketType,
    limit: number,
    upToTimestampUtc?: number
  ): MarketCandle[] {
    const safeLimit = Math.max(1, Math.min(5000, limit));
    const rows = (
      upToTimestampUtc !== undefined
        ? this.sqlite.db
            .prepare(
              `SELECT * FROM market_candles
               WHERE symbol = ? AND market_type = ? AND timestamp_utc <= ?
               ORDER BY timestamp_utc DESC LIMIT ?`
            )
            .all(symbol, marketType, upToTimestampUtc, safeLimit)
        : this.sqlite.db
            .prepare(
              `SELECT * FROM market_candles
               WHERE symbol = ? AND market_type = ?
               ORDER BY timestamp_utc DESC LIMIT ?`
            )
            .all(symbol, marketType, safeLimit)
    ) as Array<Record<string, unknown>>;

    return rows.reverse().map((r) => this.mapCandleRow(r));
  }

  public getCandlesPaginated(
    symbol: string,
    marketType: MarketType,
    offset: number,
    limit: number
  ): MarketCandle[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM market_candles
         WHERE symbol = ? AND market_type = ?
         ORDER BY timestamp_utc DESC LIMIT ? OFFSET ?`
      )
      .all(symbol, marketType, Math.min(500, limit), Math.max(0, offset)) as Array<
      Record<string, unknown>
    >;
    return rows.map((r) => this.mapCandleRow(r));
  }

  public getCandlesInRangeAscending(
    symbol: string,
    marketType: MarketType,
    startUtc: number,
    endUtc: number
  ): MarketCandle[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM market_candles
         WHERE symbol = ? AND market_type = ? AND timestamp_utc >= ? AND timestamp_utc <= ?
         ORDER BY timestamp_utc ASC`
      )
      .all(symbol, marketType, startUtc, endUtc) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapCandleRow(r));
  }

  public getCandleStats(symbol: string, marketType: MarketType): {
    count: number;
    earliestUtc: number | null;
    latestUtc: number | null;
    missingGaps: number;
    missingSamples: number[];
  } {
    const agg = this.sqlite.db
      .prepare(
        `SELECT COUNT(*) as cnt, MIN(timestamp_utc) as min_ts, MAX(timestamp_utc) as max_ts
         FROM market_candles WHERE symbol = ? AND market_type = ?`
      )
      .get(symbol, marketType) as {
      cnt: number;
      min_ts: number | null;
      max_ts: number | null;
    };

    if (!agg || agg.cnt === 0 || agg.min_ts === null || agg.max_ts === null) {
      return {
        count: 0,
        earliestUtc: null,
        latestUtc: null,
        missingGaps: 0,
        missingSamples: [],
      };
    }

    const expectedTotal = Math.floor((agg.max_ts - agg.min_ts) / HOUR_MS) + 1;
    const missingGaps = Math.max(0, expectedTotal - agg.cnt);

    const missingSamples: number[] = [];
    if (missingGaps > 0) {
      const tsRows = this.sqlite.db
        .prepare(
          `SELECT timestamp_utc FROM market_candles
           WHERE symbol = ? AND market_type = ?
           ORDER BY timestamp_utc ASC`
        )
        .all(symbol, marketType) as Array<{ timestamp_utc: number }>;

      for (let i = 1; i < tsRows.length && missingSamples.length < 25; i++) {
        let prev = tsRows[i - 1].timestamp_utc;
        const curr = tsRows[i].timestamp_utc;
        while (prev + HOUR_MS < curr && missingSamples.length < 25) {
          prev += HOUR_MS;
          missingSamples.push(prev);
        }
      }
    }

    return {
      count: agg.cnt,
      earliestUtc: agg.min_ts,
      latestUtc: agg.max_ts,
      missingGaps,
      missingSamples,
    };
  }

  public saveFeatureSnapshot(snapshot: FeatureSnapshot): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO market_features (
          snapshot_id, timestamp_utc, symbol, market_type, feature_version,
          raw_values_json, normalized_vector_json, availability_json,
          unavailable_features_json, ewma_volatility, is_valid_for_prediction, validation_reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(symbol, market_type, timestamp_utc, feature_version) DO UPDATE SET
          raw_values_json = excluded.raw_values_json,
          normalized_vector_json = excluded.normalized_vector_json,
          availability_json = excluded.availability_json,
          unavailable_features_json = excluded.unavailable_features_json,
          ewma_volatility = excluded.ewma_volatility,
          is_valid_for_prediction = excluded.is_valid_for_prediction,
          validation_reason = excluded.validation_reason`
      )
      .run(
        snapshot.snapshotId,
        snapshot.timestampUtc,
        snapshot.symbol,
        snapshot.marketType,
        snapshot.featureVersion,
        JSON.stringify(snapshot.rawValues),
        JSON.stringify(snapshot.normalizedVector),
        JSON.stringify(snapshot.availability),
        JSON.stringify(snapshot.unavailableFeatures),
        snapshot.ewmaVolatility,
        snapshot.isValidForPrediction ? 1 : 0,
        snapshot.validationReason
      );
  }

  public getFeatureSnapshotById(snapshotId: string): FeatureSnapshot | null {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM market_features WHERE snapshot_id = ?`)
      .get(snapshotId) as Record<string, unknown> | undefined;
    return row ? this.mapFeatureRow(row) : null;
  }

  public getLatestFeatureSnapshot(
    symbol: string,
    marketType: MarketType,
    featureVersion: string
  ): FeatureSnapshot | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM market_features
         WHERE symbol = ? AND market_type = ? AND feature_version = ?
         ORDER BY timestamp_utc DESC LIMIT 1`
      )
      .get(symbol, marketType, featureVersion) as Record<string, unknown> | undefined;
    return row ? this.mapFeatureRow(row) : null;
  }

  public getFeatureSnapshotAt(
    symbol: string,
    marketType: MarketType,
    timestampUtc: number,
    featureVersion: string
  ): FeatureSnapshot | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT * FROM market_features
         WHERE symbol = ? AND market_type = ? AND timestamp_utc = ? AND feature_version = ?`
      )
      .get(symbol, marketType, timestampUtc, featureVersion) as Record<string, unknown> | undefined;
    return row ? this.mapFeatureRow(row) : null;
  }

  public insertPredictionsImmutable(records: PredictionRecord[]): void {
    if (records.length === 0) return;
    const stmt = this.sqlite.db.prepare(`
      INSERT OR IGNORE INTO prediction_records (
        prediction_id, timestamp_utc, target_timestamp_utc, symbol, market_type,
        timeframe, current_price, model_version, model_role, feature_version,
        input_snapshot_id, horizon, predicted_direction,
        probability_up, probability_down, probability_sideways,
        predicted_return, predicted_price, lower_prediction_bound, upper_prediction_bound,
        confidence_score, prediction_status, created_at_utc
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);

    this.sqlite.withTransaction(() => {
      for (const p of records) {
        stmt.run(
          p.predictionId,
          p.timestampUtc,
          p.targetTimestampUtc,
          p.symbol,
          p.marketType,
          p.timeframe,
          p.currentPrice,
          p.modelVersion,
          p.modelRole,
          p.featureVersion,
          p.inputSnapshotId,
          p.horizon,
          p.predictedDirection,
          p.probabilityUp,
          p.probabilityDown,
          p.probabilitySideways,
          p.predictedReturn,
          p.predictedPrice,
          p.lowerPredictionBound,
          p.upperPredictionBound,
          p.confidenceScore,
          p.predictionStatus,
          p.createdAtUtc
        );
      }
    });
  }

  public updatePredictionStatus(predictionId: string, status: PredictionStatus): void {
    this.sqlite.db
      .prepare(`UPDATE prediction_records SET prediction_status = ? WHERE prediction_id = ?`)
      .run(status, predictionId);
  }

  public getPendingPredictionsReadyForEvaluation(maxTargetTimestampUtc: number): PredictionRecord[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT p.* FROM prediction_records p
         LEFT JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE o.outcome_id IS NULL
           AND p.prediction_status IN ('PENDING', 'PARTIALLY_EVALUATED')
           AND p.target_timestamp_utc <= ?
         ORDER BY p.target_timestamp_utc ASC, p.horizon ASC`
      )
      .all(maxTargetTimestampUtc) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapPredictionRow(r));
  }

  public getPredictionsWithOutcomes(
    symbol: string,
    marketType: MarketType,
    modelRole?: 'CHAMPION' | 'CHALLENGER',
    limit = 200
  ): PredictionWithOutcome[] {
    const safeLimit = Math.max(1, Math.min(1000, limit));
    const sql = modelRole
      ? `SELECT p.*, o.outcome_id, o.actual_close_price, o.actual_log_return, o.actual_pct_return,
                o.actual_direction, o.directional_correct, o.price_error, o.abs_price_error,
                o.return_error, o.brier_score, o.log_loss, o.evaluated_at_utc
         FROM prediction_records p
         LEFT JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE p.symbol = ? AND p.market_type = ? AND p.model_role = ?
         ORDER BY p.timestamp_utc DESC, p.horizon ASC
         LIMIT ?`
      : `SELECT p.*, o.outcome_id, o.actual_close_price, o.actual_log_return, o.actual_pct_return,
                o.actual_direction, o.directional_correct, o.price_error, o.abs_price_error,
                o.return_error, o.brier_score, o.log_loss, o.evaluated_at_utc
         FROM prediction_records p
         LEFT JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE p.symbol = ? AND p.market_type = ?
         ORDER BY p.timestamp_utc DESC, p.horizon ASC
         LIMIT ?`;

    const rows = (modelRole
      ? this.sqlite.db.prepare(sql).all(symbol, marketType, modelRole, safeLimit)
      : this.sqlite.db.prepare(sql).all(symbol, marketType, safeLimit)) as Array<
      Record<string, unknown>
    >;

    return rows.map((r) => this.mapJoinedPredictionOutcome(r));
  }

  public getLatestBatchPredictions(
    symbol: string,
    marketType: MarketType,
    modelRole: 'CHAMPION' | 'CHALLENGER' = 'CHAMPION'
  ): PredictionWithOutcome[] {
    const latestRow = this.sqlite.db
      .prepare(
        `SELECT MAX(timestamp_utc) as latest_ts
         FROM prediction_records
         WHERE symbol = ? AND market_type = ? AND model_role = ?`
      )
      .get(symbol, marketType, modelRole) as { latest_ts: number | null } | undefined;

    if (!latestRow || latestRow.latest_ts === null) return [];

    const rows = this.sqlite.db
      .prepare(
        `SELECT p.*, o.outcome_id, o.actual_close_price, o.actual_log_return, o.actual_pct_return,
                o.actual_direction, o.directional_correct, o.price_error, o.abs_price_error,
                o.return_error, o.brier_score, o.log_loss, o.evaluated_at_utc
         FROM prediction_records p
         LEFT JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE p.symbol = ? AND p.market_type = ? AND p.model_role = ? AND p.timestamp_utc = ?
         ORDER BY p.horizon ASC`
      )
      .all(symbol, marketType, modelRole, latestRow.latest_ts) as Array<Record<string, unknown>>;

    return rows.map((r) => this.mapJoinedPredictionOutcome(r));
  }

  public saveOutcomeAndCompletePrediction(outcome: PredictionOutcome): void {
    this.sqlite.withTransaction(() => {
      this.sqlite.db
        .prepare(
          `INSERT OR IGNORE INTO prediction_outcomes (
            outcome_id, prediction_id, symbol, market_type, horizon, target_timestamp_utc,
            actual_close_price, actual_log_return, actual_pct_return, actual_direction,
            directional_correct, price_error, abs_price_error, return_error,
            brier_score, log_loss, evaluated_at_utc
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
        )
        .run(
          outcome.outcomeId,
          outcome.predictionId,
          outcome.symbol,
          outcome.marketType,
          outcome.horizon,
          outcome.targetTimestampUtc,
          outcome.actualClosePrice,
          outcome.actualLogReturn,
          outcome.actualPctReturn,
          outcome.actualDirection,
          outcome.directionalCorrect ? 1 : 0,
          outcome.priceError,
          outcome.absPriceError,
          outcome.returnError,
          outcome.brierScore,
          outcome.logLoss,
          outcome.evaluatedAtUtc
        );

      this.sqlite.db
        .prepare(`UPDATE prediction_records SET prediction_status = 'COMPLETED' WHERE prediction_id = ?`)
        .run(outcome.predictionId);
    });
  }

  /**
   * Returns the MOST RECENT `limit` evaluated predictions sorted in ascending
   * chronological order `(targetTimestampUtc ASC, horizon ASC)`.
   * Queries DESC LIMIT ? then reverses so long-running deployments evaluate the
   * latest window rather than freezing on the oldest historical rows.
   */
  public getEvaluatedPredictionsChronological(
    symbol: string,
    marketType: MarketType,
    modelVersion?: string,
    limit = 2000
  ): PredictionWithOutcome[] {
    const safeLimit = Math.max(1, Math.min(10000, limit));
    const sql = modelVersion
      ? `SELECT p.*, o.outcome_id, o.actual_close_price, o.actual_log_return, o.actual_pct_return,
                o.actual_direction, o.directional_correct, o.price_error, o.abs_price_error,
                o.return_error, o.brier_score, o.log_loss, o.evaluated_at_utc
         FROM prediction_records p
         INNER JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE p.symbol = ? AND p.market_type = ? AND p.model_version = ?
         ORDER BY p.target_timestamp_utc DESC, p.horizon DESC
         LIMIT ?`
      : `SELECT p.*, o.outcome_id, o.actual_close_price, o.actual_log_return, o.actual_pct_return,
                o.actual_direction, o.directional_correct, o.price_error, o.abs_price_error,
                o.return_error, o.brier_score, o.log_loss, o.evaluated_at_utc
         FROM prediction_records p
         INNER JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE p.symbol = ? AND p.market_type = ?
         ORDER BY p.target_timestamp_utc DESC, p.horizon DESC
         LIMIT ?`;

    const rows = (modelVersion
      ? this.sqlite.db.prepare(sql).all(symbol, marketType, modelVersion, safeLimit)
      : this.sqlite.db.prepare(sql).all(symbol, marketType, safeLimit)) as Array<
      Record<string, unknown>
    >;

    return rows.reverse().map((r) => this.mapJoinedPredictionOutcome(r));
  }

  public getPredictionById(predictionId: string): PredictionRecord | null {
    const row = this.sqlite.db
      .prepare(`SELECT * FROM prediction_records WHERE prediction_id = ?`)
      .get(predictionId) as Record<string, unknown> | undefined;
    return row ? this.mapPredictionRow(row) : null;
  }

  public getEvaluatedPredictionById(predictionId: string): PredictionWithOutcome | null {
    const row = this.sqlite.db
      .prepare(
        `SELECT p.*, o.outcome_id, o.actual_close_price, o.actual_log_return, o.actual_pct_return,
                o.actual_direction, o.directional_correct, o.price_error, o.abs_price_error,
                o.return_error, o.brier_score, o.log_loss, o.evaluated_at_utc
         FROM prediction_records p
         INNER JOIN prediction_outcomes o ON p.prediction_id = o.prediction_id
         WHERE p.prediction_id = ?`
      )
      .get(predictionId) as Record<string, unknown> | undefined;
    return row ? this.mapJoinedPredictionOutcome(row) : null;
  }

  public getPredictionsByIds(predictionIds: string[]): Map<string, PredictionRecord> {
    const map = new Map<string, PredictionRecord>();
    const unique = Array.from(new Set(predictionIds.filter(Boolean)));
    if (unique.length === 0) return map;

    const chunkSize = 200;
    for (let i = 0; i < unique.length; i += chunkSize) {
      const slice = unique.slice(i, i + chunkSize);
      const placeholders = slice.map(() => '?').join(', ');
      const rows = this.sqlite.db
        .prepare(`SELECT * FROM prediction_records WHERE prediction_id IN (${placeholders})`)
        .all(...slice) as Array<Record<string, unknown>>;
      for (const r of rows) {
        const pred = this.mapPredictionRow(r);
        map.set(pred.predictionId, pred);
      }
    }
    return map;
  }

  public hasSnapshotBeenNormalized(snapshotId: string): boolean {
    const row = this.sqlite.db
      .prepare(
        `SELECT 1 FROM learning_events le
         INNER JOIN prediction_records pr ON le.prediction_id = pr.prediction_id
         WHERE pr.input_snapshot_id = ?
         LIMIT 1`
      )
      .get(snapshotId);
    return Boolean(row);
  }

  public insertUserDecision(decision: UserDecisionRecord): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO user_decisions (
          decision_id, prediction_id, symbol, market_type, horizon, user_decision,
          decision_timestamp_utc, decision_price, fee_rate, slippage_rate,
          actual_direction, actual_close_price, gross_return, net_realized_return,
          decision_correct, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        decision.decisionId,
        decision.predictionId,
        decision.symbol,
        decision.marketType,
        decision.horizon,
        decision.userDecision,
        decision.decisionTimestampUtc,
        decision.decisionPrice,
        decision.feeRate,
        decision.slippageRate,
        decision.actualDirection,
        decision.actualClosePrice,
        decision.grossReturn,
        decision.netRealizedReturn,
        decision.decisionCorrect === null ? null : decision.decisionCorrect ? 1 : 0,
        decision.status
      );
  }

  public getPendingUserDecisionsByPredictionId(predictionId: string): UserDecisionRecord[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM user_decisions WHERE prediction_id = ? AND status = 'PENDING'`
      )
      .all(predictionId) as Array<Record<string, unknown>>;
    return rows.map((r) => this.mapUserDecisionRow(r));
  }

  public updateUserDecisionEvaluation(
    decisionId: string,
    actualDirection: DirectionClass,
    actualClosePrice: number,
    grossReturn: number,
    netRealizedReturn: number,
    decisionCorrect: boolean
  ): void {
    this.sqlite.db
      .prepare(
        `UPDATE user_decisions
         SET actual_direction = ?, actual_close_price = ?, gross_return = ?,
             net_realized_return = ?, decision_correct = ?, status = 'EVALUATED'
         WHERE decision_id = ?`
      )
      .run(
        actualDirection,
        actualClosePrice,
        grossReturn,
        netRealizedReturn,
        decisionCorrect ? 1 : 0,
        decisionId
      );
  }

  public getUserDecisions(symbol?: string, marketType?: MarketType, limit = 100): UserDecisionRecord[] {
    const safeLimit = Math.max(1, Math.min(500, limit));
    let rows: Array<Record<string, unknown>>;
    if (symbol && marketType) {
      rows = this.sqlite.db
        .prepare(
          `SELECT * FROM user_decisions WHERE symbol = ? AND market_type = ?
           ORDER BY decision_timestamp_utc DESC LIMIT ?`
        )
        .all(symbol, marketType, safeLimit) as Array<Record<string, unknown>>;
    } else {
      rows = this.sqlite.db
        .prepare(`SELECT * FROM user_decisions ORDER BY decision_timestamp_utc DESC LIMIT ?`)
        .all(safeLimit) as Array<Record<string, unknown>>;
    }
    return rows.map((r) => this.mapUserDecisionRow(r));
  }

  public upsertModelRegistry(entry: ModelRegistryEntry): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO model_registry (
          model_version, symbol, market_type, role, feature_version,
          created_at_utc, promoted_at_utc, total_samples_trained,
          checksum_sha256, manifest_path, notes
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(model_version) DO UPDATE SET
          role = excluded.role,
          promoted_at_utc = excluded.promoted_at_utc,
          total_samples_trained = excluded.total_samples_trained,
          checksum_sha256 = excluded.checksum_sha256,
          manifest_path = excluded.manifest_path,
          notes = excluded.notes`
      )
      .run(
        entry.modelVersion,
        entry.symbol,
        entry.marketType,
        entry.role,
        entry.featureVersion,
        entry.createdAtUtc,
        entry.promotedAtUtc,
        entry.totalSamplesTrained,
        entry.checksumSha256,
        entry.manifestPath,
        entry.notes
      );
  }

  public getModelsBySymbolMarket(symbol: string, marketType: MarketType): ModelRegistryEntry[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM model_registry
         WHERE symbol = ? AND market_type = ?
         ORDER BY created_at_utc DESC`
      )
      .all(symbol, marketType) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      modelVersion: String(r.model_version),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      role: String(r.role) as ModelRole,
      featureVersion: String(r.feature_version),
      createdAtUtc: Number(r.created_at_utc),
      promotedAtUtc: r.promoted_at_utc ? Number(r.promoted_at_utc) : null,
      totalSamplesTrained: Number(r.total_samples_trained),
      checksumSha256: String(r.checksum_sha256),
      manifestPath: String(r.manifest_path),
      notes: r.notes ? String(r.notes) : null,
    }));
  }

  public upsertModelParameter(params: {
    paramId: string;
    modelVersion: string;
    symbol: string;
    marketType: MarketType;
    horizon: number;
    componentType: 'FTRL_CLASSIFIER' | 'ONLINE_REGRESSION' | 'EWMA_VOLATILITY' | 'RUNNING_STATS';
    payloadJson: string;
    checksumSha256: string;
    updatedAtUtc: number;
  }): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO model_parameters (
          param_id, model_version, symbol, market_type, horizon,
          component_type, payload_json, checksum_sha256, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(model_version, horizon, component_type) DO UPDATE SET
          payload_json = excluded.payload_json,
          checksum_sha256 = excluded.checksum_sha256,
          updated_at_utc = excluded.updated_at_utc`
      )
      .run(
        params.paramId,
        params.modelVersion,
        params.symbol,
        params.marketType,
        params.horizon,
        params.componentType,
        params.payloadJson,
        params.checksumSha256,
        params.updatedAtUtc
      );
  }

  public getModelParameters(modelVersion: string): Array<{
    horizon: number;
    componentType: string;
    payloadJson: string;
    checksumSha256: string;
  }> {
    const rows = this.sqlite.db
      .prepare(
        `SELECT horizon, component_type, payload_json, checksum_sha256
         FROM model_parameters WHERE model_version = ? ORDER BY horizon ASC`
      )
      .all(modelVersion) as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      horizon: Number(r.horizon),
      componentType: String(r.component_type),
      payloadJson: String(r.payload_json),
      checksumSha256: String(r.checksum_sha256),
    }));
  }

  public hasTrainedObservation(predictionId: string, horizon: number, modelVersion: string): boolean {
    const row = this.sqlite.db
      .prepare(
        `SELECT 1 FROM learning_events
         WHERE prediction_id = ? AND horizon = ? AND model_version = ? LIMIT 1`
      )
      .get(predictionId, horizon, modelVersion);
    return Boolean(row);
  }

  public insertLearningEvent(event: LearningEvent): boolean {
    const res = this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO learning_events (
          event_id, timestamp_utc, symbol, market_type, horizon,
          model_version, model_role, prediction_id, sample_weight,
          loss_before, loss_after, samples_after
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.eventId,
        event.timestampUtc,
        event.symbol,
        event.marketType,
        event.horizon,
        event.modelVersion,
        event.modelRole,
        event.predictionId,
        event.sampleWeight,
        event.lossBefore,
        event.lossAfter,
        event.samplesAfter
      );
    return Number(res.changes) > 0;
  }

  public getLearningEvents(symbol?: string, marketType?: MarketType, limit = 100): LearningEvent[] {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = (
      symbol && marketType
        ? this.sqlite.db
            .prepare(
              `SELECT * FROM learning_events
               WHERE symbol = ? AND market_type = ?
               ORDER BY timestamp_utc DESC LIMIT ?`
            )
            .all(symbol, marketType, safeLimit)
        : this.sqlite.db
            .prepare(`SELECT * FROM learning_events ORDER BY timestamp_utc DESC LIMIT ?`)
            .all(safeLimit)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      eventId: String(r.event_id),
      timestampUtc: Number(r.timestamp_utc),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      horizon: Number(r.horizon),
      modelVersion: String(r.model_version),
      modelRole: String(r.model_role) as 'CHAMPION' | 'CHALLENGER',
      predictionId: String(r.prediction_id),
      sampleWeight: Number(r.sample_weight),
      lossBefore: Number(r.loss_before),
      lossAfter: Number(r.loss_after),
      samplesAfter: Number(r.samples_after),
    }));
  }

  public getLearningSummary(symbol: string, marketType: MarketType): {
    totalCompleted: number;
    successfulDirectional: number;
    unsuccessfulDirectional: number;
    pendingOutcomes: number;
    modelUpdateCount: number;
    lastLearningTimestampUtc: number | null;
  } {
    const outcomes = this.sqlite.db
      .prepare(
        `SELECT COUNT(*) as total,
                SUM(CASE WHEN directional_correct = 1 THEN 1 ELSE 0 END) as wins
         FROM prediction_outcomes
         WHERE symbol = ? AND market_type = ?`
      )
      .get(symbol, marketType) as { total: number; wins: number | null };

    const pending = this.sqlite.db
      .prepare(
        `SELECT COUNT(*) as cnt FROM prediction_records
         WHERE symbol = ? AND market_type = ? AND prediction_status IN ('PENDING', 'PARTIALLY_EVALUATED')`
      )
      .get(symbol, marketType) as { cnt: number };

    const learning = this.sqlite.db
      .prepare(
        `SELECT COUNT(*) as cnt, MAX(timestamp_utc) as last_ts
         FROM learning_events WHERE symbol = ? AND market_type = ?`
      )
      .get(symbol, marketType) as { cnt: number; last_ts: number | null };

    const totalCompleted = outcomes?.total ?? 0;
    const wins = outcomes?.wins ?? 0;
    return {
      totalCompleted,
      successfulDirectional: wins,
      unsuccessfulDirectional: Math.max(0, totalCompleted - wins),
      pendingOutcomes: pending?.cnt ?? 0,
      modelUpdateCount: learning?.cnt ?? 0,
      lastLearningTimestampUtc: learning?.last_ts ?? null,
    };
  }

  public insertRegimeEvent(event: RegimeEvent): void {
    this.sqlite.db
      .prepare(
        `INSERT OR IGNORE INTO market_regimes (
          regime_id, timestamp_utc, symbol, market_type, regime_type,
          detector, metric_name, metric_value, threshold_value,
          drift_detected, confidence_multiplier, details
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        event.regimeId,
        event.timestampUtc,
        event.symbol,
        event.marketType,
        event.regimeType,
        event.detector,
        event.metricName,
        event.metricValue,
        event.thresholdValue,
        event.driftDetected ? 1 : 0,
        event.confidenceMultiplier,
        event.details
      );
  }

  public getRegimeEvents(symbol?: string, marketType?: MarketType, limit = 100): RegimeEvent[] {
    const safeLimit = Math.max(1, Math.min(500, limit));
    const rows = (
      symbol && marketType
        ? this.sqlite.db
            .prepare(
              `SELECT * FROM market_regimes WHERE symbol = ? AND market_type = ?
               ORDER BY timestamp_utc DESC LIMIT ?`
            )
            .all(symbol, marketType, safeLimit)
        : this.sqlite.db
            .prepare(`SELECT * FROM market_regimes ORDER BY timestamp_utc DESC LIMIT ?`)
            .all(safeLimit)
    ) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      regimeId: String(r.regime_id),
      timestampUtc: Number(r.timestamp_utc),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      regimeType: String(r.regime_type) as RegimeEvent['regimeType'],
      detector: String(r.detector) as RegimeEvent['detector'],
      metricName: String(r.metric_name),
      metricValue: Number(r.metric_value),
      thresholdValue: Number(r.threshold_value),
      driftDetected: Number(r.drift_detected) === 1,
      confidenceMultiplier: Number(r.confidence_multiplier),
      details: String(r.details),
    }));
  }

  public insertModelEvaluation(ev: ChampionChallengerComparison): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO model_evaluations (
          evaluation_id, timestamp_utc, symbol, market_type, horizon,
          champion_version, challenger_version, window_start_utc, window_end_utc,
          sample_count, champion_metrics_json, challenger_metrics_json, decision, reason
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
      )
      .run(
        ev.evaluationId,
        ev.timestampUtc,
        ev.symbol,
        ev.marketType,
        ev.horizon,
        ev.championVersion,
        ev.challengerVersion,
        ev.windowStartUtc,
        ev.windowEndUtc,
        ev.sampleCount,
        JSON.stringify(ev.championMetrics),
        JSON.stringify(ev.challengerMetrics),
        ev.decision,
        ev.reason
      );
  }

  public getModelEvaluations(
    symbol: string,
    marketType: MarketType,
    limit = 30
  ): ChampionChallengerComparison[] {
    const rows = this.sqlite.db
      .prepare(
        `SELECT * FROM model_evaluations
         WHERE symbol = ? AND market_type = ?
         ORDER BY timestamp_utc DESC LIMIT ?`
      )
      .all(symbol, marketType, limit) as Array<Record<string, unknown>>;

    return rows.map((r) => ({
      evaluationId: String(r.evaluation_id),
      timestampUtc: Number(r.timestamp_utc),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      horizon: r.horizon === null ? null : Number(r.horizon),
      championVersion: String(r.champion_version),
      challengerVersion: String(r.challenger_version),
      windowStartUtc: Number(r.window_start_utc),
      windowEndUtc: Number(r.window_end_utc),
      sampleCount: Number(r.sample_count),
      championMetrics: JSON.parse(String(r.champion_metrics_json)),
      challengerMetrics: JSON.parse(String(r.challenger_metrics_json)),
      decision: String(r.decision) as ChampionChallengerComparison['decision'],
      reason: String(r.reason),
    }));
  }

  public upsertSyncState(state: SyncState): void {
    this.sqlite.db
      .prepare(
        `INSERT INTO data_sync_state (
          symbol, market_type, last_synced_timestamp_utc, earliest_timestamp_utc,
          total_candles, missing_count, status, last_error, updated_at_utc
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(symbol, market_type) DO UPDATE SET
          last_synced_timestamp_utc = excluded.last_synced_timestamp_utc,
          earliest_timestamp_utc = excluded.earliest_timestamp_utc,
          total_candles = excluded.total_candles,
          missing_count = excluded.missing_count,
          status = excluded.status,
          last_error = excluded.last_error,
          updated_at_utc = excluded.updated_at_utc`
      )
      .run(
        state.symbol,
        state.marketType,
        state.lastSyncedTimestampUtc,
        state.earliestTimestampUtc,
        state.totalCandles,
        state.missingCount,
        state.status,
        state.lastError,
        state.updatedAtUtc
      );
  }

  public getAllSyncStates(): SyncState[] {
    const rows = this.sqlite.db
      .prepare(`SELECT * FROM data_sync_state ORDER BY symbol ASC, market_type ASC`)
      .all() as Array<Record<string, unknown>>;
    return rows.map((r) => ({
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      lastSyncedTimestampUtc: Number(r.last_synced_timestamp_utc),
      earliestTimestampUtc: r.earliest_timestamp_utc ? Number(r.earliest_timestamp_utc) : null,
      totalCandles: Number(r.total_candles),
      missingCount: Number(r.missing_count),
      status: String(r.status) as SyncState['status'],
      lastError: r.last_error ? String(r.last_error) : null,
      updatedAtUtc: Number(r.updated_at_utc),
    }));
  }

  private mapJoinedPredictionOutcome(r: Record<string, unknown>): PredictionWithOutcome {
    const pred = this.mapPredictionRow(r);
    const outcome: PredictionOutcome | null = r.outcome_id
      ? {
          outcomeId: String(r.outcome_id),
          predictionId: pred.predictionId,
          symbol: pred.symbol,
          marketType: pred.marketType,
          horizon: pred.horizon,
          targetTimestampUtc: pred.targetTimestampUtc,
          actualClosePrice: Number(r.actual_close_price),
          actualLogReturn: Number(r.actual_log_return),
          actualPctReturn: Number(r.actual_pct_return),
          actualDirection: String(r.actual_direction) as DirectionClass,
          directionalCorrect: Number(r.directional_correct) === 1,
          priceError: Number(r.price_error),
          absPriceError: Number(r.abs_price_error),
          returnError: Number(r.return_error),
          brierScore: Number(r.brier_score),
          logLoss: Number(r.log_loss),
          evaluatedAtUtc: Number(r.evaluated_at_utc),
        }
      : null;
    return { ...pred, outcome };
  }

  private mapCandleRow(r: Record<string, unknown>): MarketCandle {
    return {
      timestampUtc: Number(r.timestamp_utc),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      open: Number(r.open),
      high: Number(r.high),
      low: Number(r.low),
      close: Number(r.close),
      volume: Number(r.volume),
      quoteVolume: Number(r.quote_volume),
      tradeCount: Number(r.trade_count),
      takerBuyVolume: Number(r.taker_buy_volume),
      takerBuyQuoteVolume: Number(r.taker_buy_quote_volume),
      openInterest: r.open_interest === null ? null : Number(r.open_interest),
      fundingRate: r.funding_rate === null ? null : Number(r.funding_rate),
      longShortRatio: r.long_short_ratio === null ? null : Number(r.long_short_ratio),
      liquidationData: r.liquidation_data === null ? null : Number(r.liquidation_data),
      dataQualityFlags: JSON.parse(String(r.data_quality_flags)) as DataQualityFlag[],
    };
  }

  private mapFeatureRow(r: Record<string, unknown>): FeatureSnapshot {
    return {
      snapshotId: String(r.snapshot_id),
      timestampUtc: Number(r.timestamp_utc),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      featureVersion: String(r.feature_version),
      rawValues: JSON.parse(String(r.raw_values_json)),
      normalizedVector: JSON.parse(String(r.normalized_vector_json)),
      availability: JSON.parse(String(r.availability_json)),
      unavailableFeatures: JSON.parse(String(r.unavailable_features_json)) as FeatureName[],
      ewmaVolatility: Number(r.ewma_volatility),
      isValidForPrediction: Number(r.is_valid_for_prediction) === 1,
      validationReason: r.validation_reason ? String(r.validation_reason) : null,
    };
  }

  private mapPredictionRow(r: Record<string, unknown>): PredictionRecord {
    return {
      predictionId: String(r.prediction_id),
      timestampUtc: Number(r.timestamp_utc),
      targetTimestampUtc: Number(r.target_timestamp_utc),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      timeframe: '1h',
      currentPrice: Number(r.current_price),
      modelVersion: String(r.model_version),
      modelRole: String(r.model_role) as 'CHAMPION' | 'CHALLENGER',
      featureVersion: String(r.feature_version),
      inputSnapshotId: String(r.input_snapshot_id),
      horizon: Number(r.horizon),
      predictedDirection: String(r.predicted_direction) as DirectionClass,
      probabilityUp: Number(r.probability_up),
      probabilityDown: Number(r.probability_down),
      probabilitySideways: Number(r.probability_sideways),
      predictedReturn: Number(r.predicted_return),
      predictedPrice: Number(r.predicted_price),
      lowerPredictionBound: Number(r.lower_prediction_bound),
      upperPredictionBound: Number(r.upper_prediction_bound),
      confidenceScore: Number(r.confidence_score),
      predictionStatus: String(r.prediction_status) as PredictionStatus,
      createdAtUtc: Number(r.created_at_utc),
    };
  }

  private mapUserDecisionRow(r: Record<string, unknown>): UserDecisionRecord {
    return {
      decisionId: String(r.decision_id),
      predictionId: String(r.prediction_id),
      symbol: String(r.symbol),
      marketType: String(r.market_type) as MarketType,
      horizon: Number(r.horizon),
      userDecision: String(r.user_decision) as UserDecisionType,
      decisionTimestampUtc: Number(r.decision_timestamp_utc),
      decisionPrice: Number(r.decision_price),
      feeRate: Number(r.fee_rate),
      slippageRate: Number(r.slippage_rate),
      actualDirection: r.actual_direction ? (String(r.actual_direction) as DirectionClass) : null,
      actualClosePrice: r.actual_close_price === null ? null : Number(r.actual_close_price),
      grossReturn: r.gross_return === null ? null : Number(r.gross_return),
      netRealizedReturn: r.net_realized_return === null ? null : Number(r.net_realized_return),
      decisionCorrect:
        r.decision_correct === null ? null : Number(r.decision_correct) === 1,
      status: String(r.status) as UserDecisionRecord['status'],
    };
  }
}
