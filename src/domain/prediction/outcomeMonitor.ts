import type { EngineConfig } from '../../core/configuration/config.ts';
import { sha256 } from '../../core/utilities/math.ts';
import type { MarketRepository } from '../../data/repository/marketRepository.ts';
import { OnlineLearningEngine } from '../learning/onlineLearningEngine.ts';
import type { PredictionOutcome } from './types.ts';
import type { UserDecisionService } from '../risk/userDecisionService.ts';

export class OutcomeMonitor {
  private readonly config: EngineConfig;
  private readonly repo: MarketRepository;
  private readonly learningEngine: OnlineLearningEngine;
  private readonly userDecisionService: UserDecisionService;

  constructor(
    config: EngineConfig,
    repo: MarketRepository,
    learningEngine: OnlineLearningEngine,
    userDecisionService: UserDecisionService
  ) {
    this.config = config;
    this.repo = repo;
    this.learningEngine = learningEngine;
    this.userDecisionService = userDecisionService;
  }

  public evaluateReadyOutcomes(
    latestClosedHourOpenUtc: number,
    options?: { deferPersist?: boolean }
  ): {
    evaluatedCount: number;
    trainedUpdates: number;
  } {
    const readyPredictions = this.repo.getPendingPredictionsReadyForEvaluation(latestClosedHourOpenUtc);
    let evaluatedCount = 0;
    let trainedUpdates = 0;
    const touchedPairs = new Map<string, { symbol: string; marketType: 'SPOT' | 'FUTURES' }>();

    for (const pred of readyPredictions) {
      const targetCandle = this.repo.getCandleByTimestamp(
        pred.symbol,
        pred.marketType,
        pred.targetTimestampUtc
      );
      if (!targetCandle) {
        continue;
      }
      if (targetCandle.dataQualityFlags.includes('OHLC_INVALID') || targetCandle.close <= 0) {
        this.repo.updatePredictionStatus(pred.predictionId, 'INVALIDATED_BY_DATA_QUALITY');
        continue;
      }

      const actualClosePrice = targetCandle.close;
      const actualLogReturn = Math.log(actualClosePrice / Math.max(1e-12, pred.currentPrice));
      const actualPctReturn = (actualClosePrice - pred.currentPrice) / Math.max(1e-12, pred.currentPrice);
      const actualDirection = OnlineLearningEngine.classifyReturn(
        actualLogReturn,
        this.config.sidewaysReturnThreshold
      );

      const directionalCorrect = pred.predictedDirection === actualDirection;
      const priceError = pred.predictedPrice - actualClosePrice;
      const absPriceError = Math.abs(priceError);
      const returnError = pred.predictedReturn - actualLogReturn;
      const { brierScore, logLoss } = OnlineLearningEngine.computeBrierAndLogLoss(
        {
          up: pred.probabilityUp,
          down: pred.probabilityDown,
          sideways: pred.probabilitySideways,
        },
        actualDirection
      );

      const outcome: PredictionOutcome = {
        outcomeId: sha256(`${pred.predictionId}:outcome`),
        predictionId: pred.predictionId,
        symbol: pred.symbol,
        marketType: pred.marketType,
        horizon: pred.horizon,
        targetTimestampUtc: pred.targetTimestampUtc,
        actualClosePrice,
        actualLogReturn,
        actualPctReturn,
        actualDirection,
        directionalCorrect,
        priceError,
        absPriceError,
        returnError,
        brierScore,
        logLoss,
        evaluatedAtUtc: Date.now(),
      };

      this.repo.saveOutcomeAndCompletePrediction(outcome);
      evaluatedCount += 1;

      this.userDecisionService.evaluateDecisionsForPrediction(pred, outcome);

      const snapshot = this.repo.getFeatureSnapshotById(pred.inputSnapshotId);
      if (snapshot) {
        const res = this.learningEngine.learnFromCompletedOutcome({
          prediction: pred,
          outcome,
          snapshot,
          sampleWeight: 1.0,
          deferPersist: true,
        });
        if (res.updatedChampion || res.updatedChallenger) {
          trainedUpdates += 1;
          touchedPairs.set(`${pred.symbol}:${pred.marketType}`, {
            symbol: pred.symbol,
            marketType: pred.marketType,
          });
        }
      }
    }

    if (!options?.deferPersist && touchedPairs.size > 0) {
      for (const pair of touchedPairs.values()) {
        this.learningEngine.persistAll(pair.symbol, pair.marketType);
      }
    }

    return { evaluatedCount, trainedUpdates };
  }
}
