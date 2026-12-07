import type { EngineConfig, MarketType } from '../../core/configuration/config.ts';
import { logger } from '../../core/logging/logger.ts';
import { safeDivide, sha256 } from '../../core/utilities/math.ts';
import type { MarketRepository } from '../../data/repository/marketRepository.ts';
import type { FileStorageManager } from '../../data/synchronization/fileStorageManager.ts';
import {
  OnlineProbabilityCalibrator,
  type CalibratorSerializedState,
} from '../../engine/calibration/calibrator.ts';
import { FtrlProximalClassifier, type FtrlSerializedState } from '../../engine/classifier/ftrlClassifier.ts';
import { PredictionEnsembleBundle } from '../../engine/ensemble/predictionEnsemble.ts';
import {
  OnlineLinearRegression,
  type OnlineRegressionSerialized,
} from '../../engine/regression/onlineLinearRegression.ts';
import { EwmaVolatilityModel, type EwmaVolatilityState } from '../../engine/volatility/ewmaVolatility.ts';
import { FEATURE_NAMES, FEATURE_SCHEMA_VERSION, type FeatureSnapshot } from '../features/types.ts';
import { RunningNormalizationStats } from '../features/featureEngineer.ts';
import type { DirectionClass } from '../market/types.ts';
import type { PredictionOutcome, PredictionRecord } from '../prediction/types.ts';
import type { LearningEvent, ModelRegistryEntry } from './types.ts';

export interface ActivePairModels {
  champion: PredictionEnsembleBundle;
  challenger: PredictionEnsembleBundle;
  normalizer: RunningNormalizationStats;
  normalizedSnapshots: Set<string>;
}

export class OnlineLearningEngine {
  private readonly modelsByKey = new Map<string, ActivePairModels>();
  private readonly config: EngineConfig;
  private readonly repo: MarketRepository;
  private readonly storage: FileStorageManager;

  constructor(
    config: EngineConfig,
    repo: MarketRepository,
    storage: FileStorageManager
  ) {
    this.config = config;
    this.repo = repo;
    this.storage = storage;
  }

  private key(symbol: string, marketType: MarketType): string {
    return `${symbol}:${marketType}`;
  }

  public getOrLoadPairModels(symbol: string, marketType: MarketType): ActivePairModels {
    const k = this.key(symbol, marketType);
    const cached = this.modelsByKey.get(k);
    if (cached) return cached;

    const registry = this.repo.getModelsBySymbolMarket(symbol, marketType);
    const champEntry = registry.find((m) => m.role === 'CHAMPION');
    const chalEntry = registry.find((m) => m.role === 'CHALLENGER');

    let champion: PredictionEnsembleBundle;
    let challenger: PredictionEnsembleBundle;
    let normalizer = new RunningNormalizationStats(FEATURE_NAMES.length);

    if (champEntry) {
      const loaded = this.loadBundleFromPersistence(champEntry, 'CHAMPION');
      champion = loaded.bundle;
      if (loaded.normalizer) normalizer = loaded.normalizer;
    } else {
      const vChamp = `${symbol}_${marketType}_champ_v1`;
      champion = new PredictionEnsembleBundle(vChamp, symbol, marketType, 'CHAMPION', this.config);
      this.persistBundle(champion, normalizer, 'CHAMPION', 'Initial champion model');
    }

    if (chalEntry) {
      const loaded = this.loadBundleFromPersistence(chalEntry, 'CHALLENGER');
      challenger = loaded.bundle;
    } else {
      const vChal = `${symbol}_${marketType}_chal_v1`;
      challenger = champion.cloneAs(vChal, 'CHALLENGER');
      this.persistBundle(challenger, normalizer, 'CHALLENGER', 'Initial challenger model');
    }

    const pair: ActivePairModels = {
      champion,
      challenger,
      normalizer,
      normalizedSnapshots: new Set<string>(),
    };
    this.modelsByKey.set(k, pair);
    return pair;
  }

  private recordNormalizedSnapshot(pair: ActivePairModels, snapshotId: string): void {
    pair.normalizedSnapshots.add(snapshotId);
    if (pair.normalizedSnapshots.size > 10_000) {
      const iter = pair.normalizedSnapshots.values();
      for (let i = 0; i < 2000; i++) {
        const next = iter.next();
        if (next.done) break;
        pair.normalizedSnapshots.delete(next.value);
      }
    }
  }

  public learnFromCompletedOutcome(params: {
    prediction: PredictionRecord;
    outcome: PredictionOutcome;
    snapshot: FeatureSnapshot;
    sampleWeight?: number;
    deferPersist?: boolean;
  }): { updatedChampion: boolean; updatedChallenger: boolean } {
    const { prediction, outcome, snapshot, deferPersist } = params;
    const sampleWeight = params.sampleWeight ?? 1.0;
    const pair = this.getOrLoadPairModels(prediction.symbol, prediction.marketType);

    const chalHorizon = pair.challenger.horizons.get(prediction.horizon);
    const chalEligible =
      Boolean(chalHorizon) &&
      !this.repo.hasTrainedObservation(
        prediction.predictionId,
        prediction.horizon,
        pair.challenger.modelVersion
      );

    const champHorizon = pair.champion.horizons.get(prediction.horizon);
    const champEligible =
      Boolean(champHorizon) &&
      prediction.modelRole === 'CHAMPION' &&
      !this.repo.hasTrainedObservation(
        prediction.predictionId,
        prediction.horizon,
        pair.champion.modelVersion
      );

    // Update running normalization strictly once per unique snapshot and only when learning occurs
    if ((chalEligible || champEligible) && !pair.normalizedSnapshots.has(snapshot.snapshotId)) {
      if (!this.repo.hasSnapshotBeenNormalized(snapshot.snapshotId)) {
        pair.normalizer.update(snapshot.rawValues, snapshot.availability);
      }
      this.recordNormalizedSnapshot(pair, snapshot.snapshotId);
    }

    if (prediction.horizon === 1 && (chalEligible || champEligible)) {
      pair.champion.volatility.update(outcome.actualLogReturn, outcome.targetTimestampUtc);
      pair.challenger.volatility.update(outcome.actualLogReturn, outcome.targetTimestampUtc);
    }

    let updatedChampion = false;
    let updatedChallenger = false;

    if (chalEligible && chalHorizon) {
      const clsRes = chalHorizon.classifier.update(
        snapshot.normalizedVector,
        outcome.actualDirection,
        sampleWeight
      );
      chalHorizon.regressor.update(
        snapshot.normalizedVector,
        outcome.actualLogReturn,
        sampleWeight,
        prediction.horizon
      );
      chalHorizon.calibrator.update(
        {
          up: prediction.probabilityUp,
          down: prediction.probabilityDown,
          sideways: prediction.probabilitySideways,
        },
        outcome.actualDirection
      );
      if (chalHorizon.classifier.samplesTrained % 10 === 0) {
        chalHorizon.classifier.temperature = chalHorizon.calibrator.suggestTemperatureAdjustment(
          chalHorizon.classifier.temperature
        );
      }

      const event: LearningEvent = {
        eventId: sha256(
          `${prediction.predictionId}:H${prediction.horizon}:${pair.challenger.modelVersion}`
        ),
        timestampUtc: Date.now(),
        symbol: prediction.symbol,
        marketType: prediction.marketType,
        horizon: prediction.horizon,
        modelVersion: pair.challenger.modelVersion,
        modelRole: 'CHALLENGER',
        predictionId: prediction.predictionId,
        sampleWeight,
        lossBefore: clsRes.lossBefore,
        lossAfter: clsRes.lossAfter,
        samplesAfter: chalHorizon.classifier.samplesTrained,
      };
      updatedChallenger = this.repo.insertLearningEvent(event);
    }

    if (champEligible && champHorizon) {
      const conservativeWeight = sampleWeight * 0.5;
      const clsRes = champHorizon.classifier.update(
        snapshot.normalizedVector,
        outcome.actualDirection,
        conservativeWeight
      );
      champHorizon.regressor.update(
        snapshot.normalizedVector,
        outcome.actualLogReturn,
        conservativeWeight,
        prediction.horizon
      );
      champHorizon.calibrator.update(
        {
          up: prediction.probabilityUp,
          down: prediction.probabilityDown,
          sideways: prediction.probabilitySideways,
        },
        outcome.actualDirection
      );
      if (champHorizon.classifier.samplesTrained % 10 === 0) {
        champHorizon.classifier.temperature = champHorizon.calibrator.suggestTemperatureAdjustment(
          champHorizon.classifier.temperature
        );
      }

      const event: LearningEvent = {
        eventId: sha256(
          `${prediction.predictionId}:H${prediction.horizon}:${pair.champion.modelVersion}`
        ),
        timestampUtc: Date.now(),
        symbol: prediction.symbol,
        marketType: prediction.marketType,
        horizon: prediction.horizon,
        modelVersion: pair.champion.modelVersion,
        modelRole: 'CHAMPION',
        predictionId: prediction.predictionId,
        sampleWeight: conservativeWeight,
        lossBefore: clsRes.lossBefore,
        lossAfter: clsRes.lossAfter,
        samplesAfter: champHorizon.classifier.samplesTrained,
      };
      updatedChampion = this.repo.insertLearningEvent(event);
    }

    if (!deferPersist) {
      if (updatedChampion) {
        this.persistBundle(pair.champion, pair.normalizer, 'CHAMPION');
      }
      if (updatedChallenger) {
        this.persistBundle(pair.challenger, pair.normalizer, 'CHALLENGER');
      }

      if (updatedChampion || updatedChallenger) {
        this.storage.saveCheckpoint('learning_state.json', {
          updatedAtUtc: Date.now(),
          symbol: prediction.symbol,
          marketType: prediction.marketType,
          championVersion: pair.champion.modelVersion,
          championSamples: pair.champion.getTotalSamplesTrained(),
          challengerVersion: pair.challenger.modelVersion,
          challengerSamples: pair.challenger.getTotalSamplesTrained(),
        });
      }
    }

    return { updatedChampion, updatedChallenger };
  }

  public promoteChallenger(symbol: string, marketType: MarketType, reason: string): {
    oldChampionVersion: string;
    newChampionVersion: string;
    newChallengerVersion: string;
  } {
    const pair = this.getOrLoadPairModels(symbol, marketType);
    const oldChampion = pair.champion;
    const promotedChampion = pair.challenger.cloneAs(
      `${symbol}_${marketType}_champ_v${Date.now()}`,
      'CHAMPION'
    );
    const nextChallenger = promotedChampion.cloneAs(
      `${symbol}_${marketType}_chal_v${Date.now() + 1}`,
      'CHALLENGER'
    );

    this.persistBundle(oldChampion, pair.normalizer, 'previous_versions', `Archived prior to ${promotedChampion.modelVersion}`);
    this.repo.upsertModelRegistry({
      modelVersion: oldChampion.modelVersion,
      symbol,
      marketType,
      role: 'ARCHIVED',
      featureVersion: FEATURE_SCHEMA_VERSION,
      createdAtUtc: Date.now(),
      promotedAtUtc: null,
      totalSamplesTrained: oldChampion.getTotalSamplesTrained(),
      checksumSha256: sha256(oldChampion.modelVersion),
      manifestPath: 'previous_versions',
      notes: `Archived upon promotion: ${reason}`,
    });

    this.repo.upsertModelRegistry({
      modelVersion: pair.challenger.modelVersion,
      symbol,
      marketType,
      role: 'ARCHIVED',
      featureVersion: FEATURE_SCHEMA_VERSION,
      createdAtUtc: Date.now(),
      promotedAtUtc: Date.now(),
      totalSamplesTrained: pair.challenger.getTotalSamplesTrained(),
      checksumSha256: sha256(pair.challenger.modelVersion),
      manifestPath: 'previous_versions',
      notes: `Promoted into ${promotedChampion.modelVersion}`,
    });

    this.persistBundle(promotedChampion, pair.normalizer, 'CHAMPION', reason);
    this.persistBundle(nextChallenger, pair.normalizer, 'CHALLENGER', 'Spawned from promoted champion');

    pair.champion = promotedChampion;
    pair.challenger = nextChallenger;
    this.modelsByKey.set(this.key(symbol, marketType), pair);

    logger.info(
      'OnlineLearning',
      `Promoted Challenger -> ${promotedChampion.modelVersion} (archived ${oldChampion.modelVersion})`
    );

    return {
      oldChampionVersion: oldChampion.modelVersion,
      newChampionVersion: promotedChampion.modelVersion,
      newChallengerVersion: nextChallenger.modelVersion,
    };
  }

  public rollbackChampion(symbol: string, marketType: MarketType, reason: string): {
    rolledBackFrom: string;
    restoredVersion: string;
  } | null {
    const pair = this.getOrLoadPairModels(symbol, marketType);
    const registry = this.repo.getModelsBySymbolMarket(symbol, marketType);
    const archived = registry.find(
      (m) => m.role === 'ARCHIVED' && m.modelVersion.includes('_champ_')
    );
    if (!archived) {
      logger.warn('OnlineLearning', `No archived champion found for rollback on ${symbol} ${marketType}`);
      return null;
    }

    const loaded = this.loadBundleFromPersistence(archived, 'CHAMPION');
    const restoredVersion = `${archived.modelVersion}_rb_${Date.now()}`;
    const restoredBundle = loaded.bundle.cloneAs(restoredVersion, 'CHAMPION');

    const failedVersion = pair.champion.modelVersion;
    this.repo.upsertModelRegistry({
      modelVersion: failedVersion,
      symbol,
      marketType,
      role: 'ARCHIVED',
      featureVersion: FEATURE_SCHEMA_VERSION,
      createdAtUtc: Date.now(),
      promotedAtUtc: null,
      totalSamplesTrained: pair.champion.getTotalSamplesTrained(),
      checksumSha256: sha256(failedVersion),
      manifestPath: 'previous_versions',
      notes: `Rolled back: ${reason}`,
    });

    const restoredNormalizer = loaded.normalizer
      ? loaded.normalizer.clone()
      : pair.normalizer.clone();
    this.persistBundle(
      restoredBundle,
      restoredNormalizer,
      'CHAMPION',
      `Rollback from ${failedVersion}: ${reason}`
    );
    pair.champion = restoredBundle;
    // Keep Challenger persisting its own normalizer snapshot safely while Champion uses restored stats
    pair.normalizer = restoredNormalizer;
    this.modelsByKey.set(this.key(symbol, marketType), pair);

    logger.warn(
      'OnlineLearning',
      `Rolled back Champion ${failedVersion} -> ${restoredVersion} (${reason})`
    );
    return { rolledBackFrom: failedVersion, restoredVersion };
  }

  public persistAll(symbol: string, marketType: MarketType): void {
    const pair = this.getOrLoadPairModels(symbol, marketType);
    this.persistBundle(pair.champion, pair.normalizer, 'CHAMPION');
    this.persistBundle(pair.challenger, pair.normalizer, 'CHALLENGER');
  }

  public persistBundle(
    bundle: PredictionEnsembleBundle,
    normalizer: RunningNormalizationStats,
    targetFolder: 'CHAMPION' | 'CHALLENGER' | 'previous_versions',
    notes?: string
  ): void {
    const folder =
      targetFolder === 'CHAMPION'
        ? 'champion'
        : targetFolder === 'CHALLENGER'
          ? 'challenger'
          : 'previous_versions';
    const now = Date.now();
    const checksums: Record<string, string> = {};
    const prefix = `${bundle.symbol}_${bundle.marketType}`;

    this.repo.upsertModelRegistry({
      modelVersion: bundle.modelVersion,
      symbol: bundle.symbol,
      marketType: bundle.marketType,
      role: targetFolder === 'previous_versions' ? 'ARCHIVED' : targetFolder,
      featureVersion: FEATURE_SCHEMA_VERSION,
      createdAtUtc: now,
      promotedAtUtc: targetFolder === 'CHAMPION' ? now : null,
      totalSamplesTrained: bundle.getTotalSamplesTrained(),
      checksumSha256: sha256(bundle.modelVersion),
      manifestPath: `${folder}/${prefix}`,
      notes: notes ?? null,
    });

    for (const [h, ens] of bundle.horizons.entries()) {
      const clsPayload = {
        ...ens.classifier.serialize(),
        calibrator: ens.calibrator.serialize(),
      };
      const regPayload = ens.regressor.serialize();

      const clsFile = this.storage.saveModelBinary(
        folder,
        `${prefix}_classifier_h${h}.bin`,
        clsPayload
      );
      const regFile = this.storage.saveModelBinary(
        folder,
        `${prefix}_regression_h${h}.bin`,
        regPayload
      );
      checksums[`classifier_h${h}`] = clsFile.checksum;
      checksums[`regression_h${h}`] = regFile.checksum;

      this.repo.upsertModelParameter({
        paramId: `${bundle.modelVersion}:H${h}:FTRL`,
        modelVersion: bundle.modelVersion,
        symbol: bundle.symbol,
        marketType: bundle.marketType,
        horizon: h,
        componentType: 'FTRL_CLASSIFIER',
        payloadJson: JSON.stringify(clsPayload),
        checksumSha256: clsFile.checksum,
        updatedAtUtc: now,
      });

      this.repo.upsertModelParameter({
        paramId: `${bundle.modelVersion}:H${h}:REG`,
        modelVersion: bundle.modelVersion,
        symbol: bundle.symbol,
        marketType: bundle.marketType,
        horizon: h,
        componentType: 'ONLINE_REGRESSION',
        payloadJson: JSON.stringify(regPayload),
        checksumSha256: regFile.checksum,
        updatedAtUtc: now,
      });
    }

    const volPayload = bundle.volatility.serialize();
    const volFile = this.storage.saveModelBinary(folder, `${prefix}_ewma_vol.bin`, volPayload);
    this.repo.upsertModelParameter({
      paramId: `${bundle.modelVersion}:H1:EWMA`,
      modelVersion: bundle.modelVersion,
      symbol: bundle.symbol,
      marketType: bundle.marketType,
      horizon: 1,
      componentType: 'EWMA_VOLATILITY',
      payloadJson: JSON.stringify(volPayload),
      checksumSha256: volFile.checksum,
      updatedAtUtc: now,
    });

    const normPayload = normalizer.serialize();
    const normFile = this.storage.saveModelBinary(folder, `${prefix}_running_stats.bin`, normPayload);
    this.repo.upsertModelParameter({
      paramId: `${bundle.modelVersion}:H1:STATS`,
      modelVersion: bundle.modelVersion,
      symbol: bundle.symbol,
      marketType: bundle.marketType,
      horizon: 1,
      componentType: 'RUNNING_STATS',
      payloadJson: JSON.stringify(normPayload),
      checksumSha256: normFile.checksum,
      updatedAtUtc: now,
    });

    if (targetFolder !== 'previous_versions') {
      const manifest = this.storage.readManifest();
      const mKey = `${bundle.symbol}:${bundle.marketType}`;
      const prevEntry = manifest.entries[mKey] ?? {
        symbol: bundle.symbol,
        marketType: bundle.marketType,
        championVersion: bundle.modelVersion,
        challengerVersion: bundle.modelVersion,
        previousVersions: [],
        checksums: { champion: {}, challenger: {} },
      };
      if (targetFolder === 'CHAMPION') {
        if (prevEntry.championVersion && prevEntry.championVersion !== bundle.modelVersion) {
          prevEntry.previousVersions = [
            prevEntry.championVersion,
            ...prevEntry.previousVersions,
          ].slice(0, 15);
        }
        prevEntry.championVersion = bundle.modelVersion;
        prevEntry.checksums = {
          ...prevEntry.checksums,
          champion: { ...prevEntry.checksums.champion, ...checksums },
        };
      } else {
        prevEntry.challengerVersion = bundle.modelVersion;
        prevEntry.checksums = {
          ...prevEntry.checksums,
          challenger: { ...prevEntry.checksums.challenger, ...checksums },
        };
      }
      manifest.entries[mKey] = prevEntry;
      this.storage.writeManifest(manifest);
    }
  }

  private loadBundleFromPersistence(
    entry: ModelRegistryEntry,
    role: 'CHAMPION' | 'CHALLENGER'
  ): { bundle: PredictionEnsembleBundle; normalizer: RunningNormalizationStats | null } {
    const params = this.repo.getModelParameters(entry.modelVersion);
    const classifiers = new Map<number, FtrlProximalClassifier>();
    const regressors = new Map<number, OnlineLinearRegression>();
    const calibrators = new Map<number, OnlineProbabilityCalibrator>();
    let volatility: EwmaVolatilityModel | undefined;
    let normalizer: RunningNormalizationStats | null = null;

    for (const row of params) {
      if (sha256(row.payloadJson) !== row.checksumSha256) {
        throw new Error(`Model parameter checksum mismatch for ${entry.modelVersion} H${row.horizon}`);
      }
      const parsed = JSON.parse(row.payloadJson);
      if (row.componentType === 'FTRL_CLASSIFIER') {
        const clsParsed = parsed as FtrlSerializedState & { calibrator?: CalibratorSerializedState };
        classifiers.set(
          row.horizon,
          new FtrlProximalClassifier(FEATURE_NAMES.length, this.config.ftrl, clsParsed)
        );
        if (clsParsed.calibrator) {
          calibrators.set(row.horizon, new OnlineProbabilityCalibrator(clsParsed.calibrator));
        }
      } else if (row.componentType === 'ONLINE_REGRESSION') {
        regressors.set(
          row.horizon,
          new OnlineLinearRegression(
            FEATURE_NAMES.length,
            this.config.regression,
            parsed as OnlineRegressionSerialized
          )
        );
      } else if (row.componentType === 'EWMA_VOLATILITY') {
        volatility = new EwmaVolatilityModel(
          this.config.ewma.lambda,
          this.config.ewma.initialVariance,
          parsed as EwmaVolatilityState
        );
      } else if (row.componentType === 'RUNNING_STATS') {
        normalizer = new RunningNormalizationStats(FEATURE_NAMES.length, parsed);
      }
    }

    const bundle = new PredictionEnsembleBundle(
      entry.modelVersion,
      entry.symbol,
      entry.marketType,
      role,
      this.config,
      { volatility, classifiers, regressors, calibrators }
    );
    return { bundle, normalizer };
  }

  public static classifyReturn(logReturn: number, sidewaysThreshold = 0.002): DirectionClass {
    if (logReturn > sidewaysThreshold) return 'UP';
    if (logReturn < -sidewaysThreshold) return 'DOWN';
    return 'SIDEWAYS';
  }

  public static computeBrierAndLogLoss(
    probs: { up: number; down: number; sideways: number },
    actual: DirectionClass
  ): { brierScore: number; logLoss: number } {
    const yUp = actual === 'UP' ? 1 : 0;
    const yDown = actual === 'DOWN' ? 1 : 0;
    const ySide = actual === 'SIDEWAYS' ? 1 : 0;

    const brierScore =
      Math.pow(probs.up - yUp, 2) +
      Math.pow(probs.down - yDown, 2) +
      Math.pow(probs.sideways - ySide, 2);

    const pActual =
      actual === 'UP' ? probs.up : actual === 'DOWN' ? probs.down : probs.sideways;
    const logLoss = -Math.log(Math.max(1e-7, safeDivide(pActual, 1, 1e-7)));
    return { brierScore, logLoss };
  }
}
