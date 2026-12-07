import type { EngineConfig, MarketType } from '../../core/configuration/config.ts';
import { HOUR_MS } from '../../core/time/timeUtils.ts';
import { clip, sha256 } from '../../core/utilities/math.ts';
import { FEATURE_NAMES, type FeatureSnapshot } from '../../domain/features/types.ts';
import type { DirectionClass } from '../../domain/market/types.ts';
import type { PredictionRecord } from '../../domain/prediction/types.ts';
import { OnlineProbabilityCalibrator } from '../calibration/calibrator.ts';
import { FtrlProximalClassifier } from '../classifier/ftrlClassifier.ts';
import { OnlineLinearRegression } from '../regression/onlineLinearRegression.ts';
import { EwmaVolatilityModel } from '../volatility/ewmaVolatility.ts';

export interface HorizonPredictor {
  readonly horizon: number;
  predict(
    currentPrice: number,
    features: number[],
    volatilityModel: EwmaVolatilityModel,
    confidenceMultiplier: number
  ): {
    predictedDirection: DirectionClass;
    probabilityUp: number;
    probabilityDown: number;
    probabilitySideways: number;
    predictedReturn: number;
    predictedPrice: number;
    lowerPredictionBound: number;
    upperPredictionBound: number;
    confidenceScore: number;
  };
}

export class LinearFtrlHorizonEnsemble implements HorizonPredictor {
  public readonly horizon: number;
  public readonly classifier: FtrlProximalClassifier;
  public readonly regressor: OnlineLinearRegression;
  public readonly calibrator: OnlineProbabilityCalibrator;
  private readonly intervalZScore: number;

  constructor(
    horizon: number,
    classifier: FtrlProximalClassifier,
    regressor: OnlineLinearRegression,
    intervalZScore: number,
    calibrator?: OnlineProbabilityCalibrator
  ) {
    this.horizon = horizon;
    this.classifier = classifier;
    this.regressor = regressor;
    this.intervalZScore = intervalZScore;
    this.calibrator = calibrator ?? new OnlineProbabilityCalibrator();
  }

  public predict(
    currentPrice: number,
    features: number[],
    volatilityModel: EwmaVolatilityModel,
    confidenceMultiplier: number
  ) {
    const cls = this.classifier.predictProba(features);
    const reg = this.regressor.predictPrice(currentPrice, features);
    const bounds = volatilityModel.computePriceBounds(
      currentPrice,
      reg.predictedLogReturn,
      this.horizon,
      this.intervalZScore
    );

    const maxProb = Math.max(cls.up, cls.down, cls.sideways);
    const entropy =
      -(
        cls.up * Math.log(cls.up) +
        cls.down * Math.log(cls.down) +
        cls.sideways * Math.log(cls.sideways)
      ) / Math.log(3);
    const rawConfidence = (1 - entropy) * 0.65 + maxProb * 0.35;
    const confidenceScore = clip(rawConfidence * confidenceMultiplier, 0.05, 0.99);

    return {
      predictedDirection: cls.predictedDirection,
      probabilityUp: cls.up,
      probabilityDown: cls.down,
      probabilitySideways: cls.sideways,
      predictedReturn: reg.predictedLogReturn,
      predictedPrice: reg.predictedPrice,
      lowerPredictionBound: bounds.lowerBound,
      upperPredictionBound: bounds.upperBound,
      confidenceScore,
    };
  }
}

export class PredictionEnsembleBundle {
  public readonly modelVersion: string;
  public readonly symbol: string;
  public readonly marketType: MarketType;
  public readonly role: 'CHAMPION' | 'CHALLENGER';
  private readonly config: EngineConfig;
  public readonly horizons = new Map<number, LinearFtrlHorizonEnsemble>();
  public readonly volatility: EwmaVolatilityModel;

  constructor(
    modelVersion: string,
    symbol: string,
    marketType: MarketType,
    role: 'CHAMPION' | 'CHALLENGER',
    config: EngineConfig,
    saved?: {
      volatility?: EwmaVolatilityModel;
      classifiers?: Map<number, FtrlProximalClassifier>;
      regressors?: Map<number, OnlineLinearRegression>;
      calibrators?: Map<number, OnlineProbabilityCalibrator>;
    }
  ) {
    this.modelVersion = modelVersion;
    this.symbol = symbol;
    this.marketType = marketType;
    this.role = role;
    this.config = config;
    this.volatility =
      saved?.volatility ??
      new EwmaVolatilityModel(config.ewma.lambda, config.ewma.initialVariance);

    for (const h of config.horizons) {
      const classifier =
        saved?.classifiers?.get(h) ??
        new FtrlProximalClassifier(FEATURE_NAMES.length, config.ftrl);
      const regressor =
        saved?.regressors?.get(h) ??
        new OnlineLinearRegression(FEATURE_NAMES.length, config.regression);
      const calibrator = saved?.calibrators?.get(h) ?? new OnlineProbabilityCalibrator();
      this.horizons.set(
        h,
        new LinearFtrlHorizonEnsemble(h, classifier, regressor, config.ewma.intervalZScore, calibrator)
      );
    }
  }

  public getTotalSamplesTrained(): number {
    let total = 0;
    for (const h of this.horizons.values()) {
      total += h.classifier.samplesTrained;
    }
    return total;
  }

  public generateForecasts(params: {
    snapshot: FeatureSnapshot;
    currentPrice: number;
    confidenceMultiplier: number;
  }): PredictionRecord[] {
    const { snapshot, currentPrice, confidenceMultiplier } = params;
    if (!snapshot.isValidForPrediction || currentPrice <= 0) {
      return [];
    }

    const createdAtUtc = Date.now();
    const records: PredictionRecord[] = [];

    for (const h of this.config.horizons) {
      const predictor = this.horizons.get(h)!;
      const res = predictor.predict(
        currentPrice,
        snapshot.normalizedVector,
        this.volatility,
        confidenceMultiplier
      );

      const targetTimestampUtc = snapshot.timestampUtc + h * HOUR_MS;
      const predictionId = sha256(
        `${this.symbol}:${this.marketType}:${snapshot.timestampUtc}:H${h}:${this.role}:${this.modelVersion}`
      );

      records.push({
        predictionId,
        timestampUtc: snapshot.timestampUtc,
        targetTimestampUtc,
        symbol: this.symbol,
        marketType: this.marketType,
        timeframe: '1h',
        currentPrice,
        modelVersion: this.modelVersion,
        modelRole: this.role,
        featureVersion: snapshot.featureVersion,
        inputSnapshotId: snapshot.snapshotId,
        horizon: h,
        predictedDirection: res.predictedDirection,
        probabilityUp: res.probabilityUp,
        probabilityDown: res.probabilityDown,
        probabilitySideways: res.probabilitySideways,
        predictedReturn: res.predictedReturn,
        predictedPrice: res.predictedPrice,
        lowerPredictionBound: res.lowerPredictionBound,
        upperPredictionBound: res.upperPredictionBound,
        confidenceScore: res.confidenceScore,
        predictionStatus: 'PENDING',
        createdAtUtc,
      });
    }

    return records;
  }

  public cloneAs(newVersion: string, newRole: 'CHAMPION' | 'CHALLENGER'): PredictionEnsembleBundle {
    const classifiers = new Map<number, FtrlProximalClassifier>();
    const regressors = new Map<number, OnlineLinearRegression>();
    const calibrators = new Map<number, OnlineProbabilityCalibrator>();
    for (const [h, ens] of this.horizons.entries()) {
      classifiers.set(h, ens.classifier.clone());
      regressors.set(h, ens.regressor.clone());
      calibrators.set(h, ens.calibrator.clone());
    }
    const vol = new EwmaVolatilityModel(
      this.config.ewma.lambda,
      this.config.ewma.initialVariance,
      this.volatility.serialize()
    );
    return new PredictionEnsembleBundle(
      newVersion,
      this.symbol,
      this.marketType,
      newRole,
      this.config,
      { volatility: vol, classifiers, regressors, calibrators }
    );
  }
}
