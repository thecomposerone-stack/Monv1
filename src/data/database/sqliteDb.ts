import fs from 'fs';
import path from 'path';
import { DatabaseSync } from 'node:sqlite';
import { ensureDirSync } from '../../core/utilities/math.ts';
import { logger } from '../../core/logging/logger.ts';

const MAX_RETAINED_BACKUPS = 10;
const MAX_RETAINED_CORRUPT_QUARANTINE_SETS = 5;

export class SqliteDatabase {
  public db: DatabaseSync;
  public readonly dbPath: string;
  private txDepth = 0;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    ensureDirSync(path.dirname(dbPath));
    this.db = this.openAndRecoverIfNeeded(dbPath);
    this.configurePragmas();
    this.runMigrations();
  }

  private openAndRecoverIfNeeded(dbPath: string): DatabaseSync {
    const dbExists = fs.existsSync(dbPath);
    let candidate = new DatabaseSync(dbPath);

    if (dbExists) {
      let healthy = false;
      try {
        const row = candidate.prepare('PRAGMA quick_check;').get() as
          | { quick_check: string }
          | undefined;
        const integ = candidate.prepare('PRAGMA integrity_check;').get() as
          | { integrity_check: string }
          | undefined;
        healthy = row?.quick_check === 'ok' && integ?.integrity_check === 'ok';
      } catch {
        healthy = false;
      }

      if (!healthy) {
        logger.error('Database', `Corrupted SQLite database detected at ${dbPath}; initiating recovery`);
        try {
          candidate.close();
        } catch {
          // Ignore close error on corrupt DB
        }

        const stamp = Date.now();
        for (const suffix of ['', '-wal', '-shm']) {
          const file = `${dbPath}${suffix}`;
          if (fs.existsSync(file)) {
            try {
              fs.renameSync(file, `${dbPath}.corrupt.${stamp}${suffix}`);
            } catch {
              fs.rmSync(file, { force: true });
            }
          }
        }
        SqliteDatabase.pruneOldCorruptQuarantineFiles(dbPath);

        const backupDir = path.join(path.dirname(dbPath), 'backups');
        if (fs.existsSync(backupDir)) {
          const backups = fs
            .readdirSync(backupDir)
            .filter((f) => f.startsWith('engine_backup_') && f.endsWith('.db'))
            .sort()
            .reverse();
          for (const b of backups) {
            const bPath = path.join(backupDir, b);
            try {
              const testDb = new DatabaseSync(bPath);
              const check = testDb.prepare('PRAGMA integrity_check;').get() as
                | { integrity_check: string }
                | undefined;
              testDb.close();
              if (check?.integrity_check === 'ok') {
                fs.copyFileSync(bPath, dbPath);
                logger.info('Database', `Restored database from valid backup ${b}`);
                break;
              }
            } catch {
              // Skip invalid backup
            }
          }
        }

        candidate = new DatabaseSync(dbPath);
      }
    }

    return candidate;
  }

  private configurePragmas(): void {
    this.db.exec('PRAGMA journal_mode = WAL;');
    this.db.exec('PRAGMA synchronous = FULL;');
    this.db.exec('PRAGMA foreign_keys = ON;');
    this.db.exec('PRAGMA temp_store = MEMORY;');
    this.db.exec('PRAGMA cache_size = -16000;');
  }

  public withTransaction<T>(fn: () => T): T {
    const isOuter = this.txDepth === 0;
    if (isOuter) {
      this.db.exec('BEGIN IMMEDIATE;');
    }
    this.txDepth += 1;
    try {
      const result = fn();
      this.txDepth -= 1;
      if (isOuter) {
        this.db.exec('COMMIT;');
      }
      return result;
    } catch (err) {
      this.txDepth -= 1;
      if (isOuter) {
        try {
          this.db.exec('ROLLBACK;');
        } catch {
          // Ignore rollback errors if transaction already aborted
        }
      }
      throw err;
    }
  }

  public checkIntegrity(): { ok: boolean; details: string } {
    const row = this.db.prepare('PRAGMA integrity_check;').get() as
      | { integrity_check: string }
      | undefined;
    const msg = row?.integrity_check ?? 'unknown';
    return { ok: msg === 'ok', details: msg };
  }

  public createBackup(backupDir: string): string {
    ensureDirSync(backupDir);
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const targetPath = path.join(backupDir, `engine_backup_${stamp}.db`);
    this.db.exec('PRAGMA wal_checkpoint(TRUNCATE);');
    fs.copyFileSync(this.dbPath, targetPath);
    logger.info('Database', `Created SQLite backup at ${targetPath}`);
    SqliteDatabase.pruneOldBackups(backupDir);
    return targetPath;
  }

  private static pruneOldBackups(backupDir: string): void {
    try {
      const backups = fs
        .readdirSync(backupDir)
        .filter((f) => f.startsWith('engine_backup_') && f.endsWith('.db'))
        .sort()
        .reverse();
      for (const stale of backups.slice(MAX_RETAINED_BACKUPS)) {
        try {
          fs.rmSync(path.join(backupDir, stale), { force: true });
        } catch {
          // Best-effort cleanup
        }
      }
    } catch {
      // Directory may not exist yet
    }
  }

  private static pruneOldCorruptQuarantineFiles(dbPath: string): void {
    try {
      const dir = path.dirname(dbPath);
      const base = path.basename(dbPath);
      const prefix = `${base}.corrupt.`;
      const stamps = Array.from(
        new Set(
          fs
            .readdirSync(dir)
            .filter((f) => f.startsWith(prefix))
            .map((f) => f.slice(prefix.length).split('-')[0])
        )
      )
        .sort()
        .reverse();
      for (const staleStamp of stamps.slice(MAX_RETAINED_CORRUPT_QUARANTINE_SETS)) {
        for (const suffix of ['', '-wal', '-shm']) {
          const stalePath = path.join(dir, `${prefix}${staleStamp}${suffix}`);
          if (fs.existsSync(stalePath)) {
            try {
              fs.rmSync(stalePath, { force: true });
            } catch {
              // Best-effort cleanup
            }
          }
        }
      }
    } catch {
      // Ignore cleanup errors
    }
  }

  public close(): void {
    this.db.close();
  }

  private runMigrations(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at_utc INTEGER NOT NULL,
        description TEXT NOT NULL
      );
    `);

    const appliedRows = this.db
      .prepare('SELECT version FROM schema_migrations ORDER BY version ASC')
      .all() as Array<{ version: number }>;
    const appliedVersions = new Set(appliedRows.map((r) => r.version));

    if (!appliedVersions.has(1)) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS market_candles (
            timestamp_utc INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            open REAL NOT NULL,
            high REAL NOT NULL,
            low REAL NOT NULL,
            close REAL NOT NULL,
            volume REAL NOT NULL,
            quote_volume REAL NOT NULL,
            trade_count INTEGER NOT NULL,
            taker_buy_volume REAL NOT NULL,
            taker_buy_quote_volume REAL NOT NULL,
            open_interest REAL,
            funding_rate REAL,
            long_short_ratio REAL,
            liquidation_data REAL,
            data_quality_flags TEXT NOT NULL,
            PRIMARY KEY (symbol, market_type, timestamp_utc)
          );
          CREATE INDEX IF NOT EXISTS idx_candles_sym_mkt_ts
            ON market_candles(symbol, market_type, timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS market_features (
            snapshot_id TEXT PRIMARY KEY,
            timestamp_utc INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            feature_version TEXT NOT NULL,
            raw_values_json TEXT NOT NULL,
            normalized_vector_json TEXT NOT NULL,
            availability_json TEXT NOT NULL,
            unavailable_features_json TEXT NOT NULL,
            ewma_volatility REAL NOT NULL,
            is_valid_for_prediction INTEGER NOT NULL,
            validation_reason TEXT,
            UNIQUE (symbol, market_type, timestamp_utc, feature_version)
          );
          CREATE INDEX IF NOT EXISTS idx_features_sym_mkt_ts
            ON market_features(symbol, market_type, timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS model_registry (
            model_version TEXT PRIMARY KEY,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            role TEXT NOT NULL CHECK (role IN ('CHAMPION', 'CHALLENGER', 'ARCHIVED')),
            feature_version TEXT NOT NULL,
            created_at_utc INTEGER NOT NULL,
            promoted_at_utc INTEGER,
            total_samples_trained INTEGER NOT NULL DEFAULT 0,
            checksum_sha256 TEXT NOT NULL,
            manifest_path TEXT NOT NULL,
            notes TEXT
          );
          CREATE INDEX IF NOT EXISTS idx_model_registry_role
            ON model_registry(symbol, market_type, role);

          CREATE TABLE IF NOT EXISTS model_parameters (
            param_id TEXT PRIMARY KEY,
            model_version TEXT NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            horizon INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 10),
            component_type TEXT NOT NULL CHECK (component_type IN ('FTRL_CLASSIFIER', 'ONLINE_REGRESSION', 'EWMA_VOLATILITY', 'RUNNING_STATS')),
            payload_json TEXT NOT NULL,
            checksum_sha256 TEXT NOT NULL,
            updated_at_utc INTEGER NOT NULL,
            FOREIGN KEY (model_version) REFERENCES model_registry(model_version) ON DELETE CASCADE,
            UNIQUE (model_version, horizon, component_type)
          );

          CREATE TABLE IF NOT EXISTS prediction_records (
            prediction_id TEXT PRIMARY KEY,
            timestamp_utc INTEGER NOT NULL,
            target_timestamp_utc INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            timeframe TEXT NOT NULL,
            current_price REAL NOT NULL,
            model_version TEXT NOT NULL,
            model_role TEXT NOT NULL CHECK (model_role IN ('CHAMPION', 'CHALLENGER')),
            feature_version TEXT NOT NULL,
            input_snapshot_id TEXT NOT NULL,
            horizon INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 10),
            predicted_direction TEXT NOT NULL CHECK (predicted_direction IN ('UP', 'DOWN', 'SIDEWAYS')),
            probability_up REAL NOT NULL,
            probability_down REAL NOT NULL,
            probability_sideways REAL NOT NULL,
            predicted_return REAL NOT NULL,
            predicted_price REAL NOT NULL,
            lower_prediction_bound REAL NOT NULL,
            upper_prediction_bound REAL NOT NULL,
            confidence_score REAL NOT NULL,
            prediction_status TEXT NOT NULL CHECK (
              prediction_status IN ('PENDING', 'PARTIALLY_EVALUATED', 'COMPLETED', 'INVALIDATED_BY_DATA_QUALITY')
            ),
            created_at_utc INTEGER NOT NULL,
            FOREIGN KEY (input_snapshot_id) REFERENCES market_features(snapshot_id),
            FOREIGN KEY (model_version) REFERENCES model_registry(model_version),
            UNIQUE (symbol, market_type, timestamp_utc, horizon, model_role, model_version)
          );
          CREATE INDEX IF NOT EXISTS idx_predictions_lookup
            ON prediction_records(symbol, market_type, timestamp_utc DESC, horizon);
          CREATE INDEX IF NOT EXISTS idx_predictions_status_target
            ON prediction_records(prediction_status, target_timestamp_utc);

          CREATE TRIGGER IF NOT EXISTS trg_prediction_immutable
          BEFORE UPDATE ON prediction_records
          FOR EACH ROW
          WHEN (
            NEW.prediction_id != OLD.prediction_id OR
            NEW.timestamp_utc != OLD.timestamp_utc OR
            NEW.target_timestamp_utc != OLD.target_timestamp_utc OR
            NEW.symbol != OLD.symbol OR
            NEW.market_type != OLD.market_type OR
            NEW.current_price != OLD.current_price OR
            NEW.model_version != OLD.model_version OR
            NEW.input_snapshot_id != OLD.input_snapshot_id OR
            NEW.horizon != OLD.horizon OR
            NEW.predicted_direction != OLD.predicted_direction OR
            NEW.probability_up != OLD.probability_up OR
            NEW.probability_down != OLD.probability_down OR
            NEW.probability_sideways != OLD.probability_sideways OR
            NEW.predicted_return != OLD.predicted_return OR
            NEW.predicted_price != OLD.predicted_price OR
            NEW.lower_prediction_bound != OLD.lower_prediction_bound OR
            NEW.upper_prediction_bound != OLD.upper_prediction_bound OR
            NEW.confidence_score != OLD.confidence_score
          )
          BEGIN
            SELECT RAISE(ABORT, 'prediction_records rows are immutable; only prediction_status may transition');
          END;

          CREATE TABLE IF NOT EXISTS prediction_outcomes (
            outcome_id TEXT PRIMARY KEY,
            prediction_id TEXT NOT NULL UNIQUE,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            horizon INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 10),
            target_timestamp_utc INTEGER NOT NULL,
            actual_close_price REAL NOT NULL,
            actual_log_return REAL NOT NULL,
            actual_pct_return REAL NOT NULL,
            actual_direction TEXT NOT NULL CHECK (actual_direction IN ('UP', 'DOWN', 'SIDEWAYS')),
            directional_correct INTEGER NOT NULL,
            price_error REAL NOT NULL,
            abs_price_error REAL NOT NULL,
            return_error REAL NOT NULL,
            brier_score REAL NOT NULL,
            log_loss REAL NOT NULL,
            evaluated_at_utc INTEGER NOT NULL,
            FOREIGN KEY (prediction_id) REFERENCES prediction_records(prediction_id) ON DELETE CASCADE
          );
          CREATE INDEX IF NOT EXISTS idx_outcomes_sym_mkt_h
            ON prediction_outcomes(symbol, market_type, horizon, target_timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS user_decisions (
            decision_id TEXT PRIMARY KEY,
            prediction_id TEXT NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            horizon INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 10),
            user_decision TEXT NOT NULL CHECK (user_decision IN ('BUY', 'SELL', 'HOLD')),
            decision_timestamp_utc INTEGER NOT NULL,
            decision_price REAL NOT NULL,
            fee_rate REAL NOT NULL,
            slippage_rate REAL NOT NULL,
            actual_direction TEXT,
            actual_close_price REAL,
            gross_return REAL,
            net_realized_return REAL,
            decision_correct INTEGER,
            status TEXT NOT NULL CHECK (status IN ('PENDING', 'EVALUATED')),
            FOREIGN KEY (prediction_id) REFERENCES prediction_records(prediction_id)
          );
          CREATE INDEX IF NOT EXISTS idx_user_decisions_sym
            ON user_decisions(symbol, market_type, decision_timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS learning_events (
            event_id TEXT PRIMARY KEY,
            timestamp_utc INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            horizon INTEGER NOT NULL CHECK (horizon BETWEEN 1 AND 10),
            model_version TEXT NOT NULL,
            model_role TEXT NOT NULL CHECK (model_role IN ('CHAMPION', 'CHALLENGER')),
            prediction_id TEXT NOT NULL,
            sample_weight REAL NOT NULL,
            loss_before REAL NOT NULL,
            loss_after REAL NOT NULL,
            samples_after INTEGER NOT NULL,
            FOREIGN KEY (prediction_id) REFERENCES prediction_records(prediction_id),
            FOREIGN KEY (model_version) REFERENCES model_registry(model_version),
            UNIQUE (prediction_id, horizon, model_version)
          );
          CREATE INDEX IF NOT EXISTS idx_learning_events_ts
            ON learning_events(symbol, market_type, timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS model_evaluations (
            evaluation_id TEXT PRIMARY KEY,
            timestamp_utc INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            horizon INTEGER,
            champion_version TEXT NOT NULL,
            challenger_version TEXT NOT NULL,
            window_start_utc INTEGER NOT NULL,
            window_end_utc INTEGER NOT NULL,
            sample_count INTEGER NOT NULL,
            champion_metrics_json TEXT NOT NULL,
            challenger_metrics_json TEXT NOT NULL,
            decision TEXT NOT NULL CHECK (decision IN ('PROMOTED', 'REJECTED', 'HOLD_INSUFFICIENT_DATA', 'ROLLED_BACK')),
            reason TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_model_evaluations_ts
            ON model_evaluations(symbol, market_type, timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS market_regimes (
            regime_id TEXT PRIMARY KEY,
            timestamp_utc INTEGER NOT NULL,
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            regime_type TEXT NOT NULL,
            detector TEXT NOT NULL,
            metric_name TEXT NOT NULL,
            metric_value REAL NOT NULL,
            threshold_value REAL NOT NULL,
            drift_detected INTEGER NOT NULL,
            confidence_multiplier REAL NOT NULL,
            details TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_regimes_sym_ts
            ON market_regimes(symbol, market_type, timestamp_utc DESC);

          CREATE TABLE IF NOT EXISTS data_sync_state (
            symbol TEXT NOT NULL,
            market_type TEXT NOT NULL CHECK (market_type IN ('SPOT', 'FUTURES')),
            last_synced_timestamp_utc INTEGER NOT NULL,
            earliest_timestamp_utc INTEGER,
            total_candles INTEGER NOT NULL DEFAULT 0,
            missing_count INTEGER NOT NULL DEFAULT 0,
            status TEXT NOT NULL,
            last_error TEXT,
            updated_at_utc INTEGER NOT NULL,
            PRIMARY KEY (symbol, market_type)
          );

          CREATE TABLE IF NOT EXISTS application_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            timestamp_utc INTEGER NOT NULL,
            level TEXT NOT NULL CHECK (level IN ('INFO', 'WARN', 'ERROR')),
            module TEXT NOT NULL,
            message TEXT NOT NULL,
            details_json TEXT
          );
          CREATE INDEX IF NOT EXISTS idx_logs_ts ON application_logs(timestamp_utc DESC);
        `);

        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at_utc, description) VALUES (?, ?, ?)')
          .run(1, Date.now(), 'Initial adaptive candle prediction engine schema');
      });
    }

    if (!appliedVersions.has(2)) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE INDEX IF NOT EXISTS idx_predictions_snapshot_id
            ON prediction_records(input_snapshot_id);
          CREATE INDEX IF NOT EXISTS idx_learning_events_pred_id
            ON learning_events(prediction_id);
          CREATE INDEX IF NOT EXISTS idx_user_decisions_pred_id
            ON user_decisions(prediction_id);
        `);

        this.db
          .prepare('INSERT INTO schema_migrations (version, applied_at_utc, description) VALUES (?, ?, ?)')
          .run(2, Date.now(), 'Add lookup indexes for input_snapshot_id, prediction_id joins');
      });
    }
  }
}
