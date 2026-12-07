import crypto from 'crypto';
import type { EngineConfig, MarketType } from '../../core/configuration/config.ts';
import type { MarketRepository } from '../../data/repository/marketRepository.ts';
import type { UserDecisionType } from '../market/types.ts';
import type { PredictionOutcome, PredictionRecord } from '../prediction/types.ts';
import type { UserDecisionAnalytics, UserDecisionRecord } from './types.ts';

export class UserDecisionService {
  private readonly config: EngineConfig;
  private readonly repo: MarketRepository;

  constructor(config: EngineConfig, repo: MarketRepository) {
    this.config = config;
    this.repo = repo;
  }

  public recordDecision(params: {
    predictionId: string;
    userDecision: UserDecisionType;
    decisionPrice?: number;
  }): UserDecisionRecord {
    const pred = this.repo.getPredictionById(params.predictionId);
    if (!pred) {
      throw new Error(`Prediction ${params.predictionId} not found`);
    }
    if (pred.predictionStatus === 'INVALIDATED_BY_DATA_QUALITY') {
      throw new Error(`Prediction ${params.predictionId} was invalidated by data quality`);
    }
    if (
      params.decisionPrice !== undefined &&
      (!Number.isFinite(params.decisionPrice) || params.decisionPrice <= 0)
    ) {
      throw new Error('decisionPrice must be a finite positive number');
    }

    const decisionTimestampUtc = Date.now();
    const decisionPrice = params.decisionPrice ?? pred.currentPrice;
    const record: UserDecisionRecord = {
      decisionId: crypto.randomUUID(),
      predictionId: pred.predictionId,
      symbol: pred.symbol,
      marketType: pred.marketType,
      horizon: pred.horizon,
      userDecision: params.userDecision,
      decisionTimestampUtc,
      decisionPrice,
      feeRate: this.config.tradingCosts.feeRate,
      slippageRate: this.config.tradingCosts.slippageRate,
      actualDirection: null,
      actualClosePrice: null,
      grossReturn: null,
      netRealizedReturn: null,
      decisionCorrect: null,
      status: 'PENDING',
    };

    this.repo.insertUserDecision(record);

    const evaluatedPred = this.repo.getEvaluatedPredictionById(pred.predictionId);
    if (evaluatedPred?.outcome) {
      this.evaluateDecisionsForPrediction(pred, evaluatedPred.outcome);
      const refreshed = this.repo.getUserDecisions(pred.symbol, pred.marketType, 50);
      const found = refreshed.find((d) => d.decisionId === record.decisionId);
      if (found) return found;
    }

    return record;
  }

  public evaluateDecisionsForPrediction(
    prediction: PredictionRecord,
    outcome: PredictionOutcome
  ): void {
    const pending = this.repo.getPendingUserDecisionsByPredictionId(prediction.predictionId);
    const roundTripCost = 2 * (this.config.tradingCosts.feeRate + this.config.tradingCosts.slippageRate);

    for (const dec of pending) {
      const rawReturn =
        (outcome.actualClosePrice - dec.decisionPrice) / Math.max(1e-12, dec.decisionPrice);
      let grossReturn = 0;
      let netRealizedReturn = 0;
      let decisionCorrect = false;

      if (dec.userDecision === 'BUY') {
        grossReturn = rawReturn;
        netRealizedReturn = rawReturn - roundTripCost;
        decisionCorrect = outcome.actualDirection === 'UP';
      } else if (dec.userDecision === 'SELL') {
        grossReturn = -rawReturn;
        netRealizedReturn = -rawReturn - roundTripCost;
        decisionCorrect = outcome.actualDirection === 'DOWN';
      } else {
        // HOLD is correct when the move stays within round-trip trading cost (or is SIDEWAYS)
        grossReturn = 0;
        netRealizedReturn = 0;
        decisionCorrect =
          outcome.actualDirection === 'SIDEWAYS' || Math.abs(outcome.actualPctReturn) < roundTripCost;
      }

      this.repo.updateUserDecisionEvaluation(
        dec.decisionId,
        outcome.actualDirection,
        outcome.actualClosePrice,
        grossReturn,
        netRealizedReturn,
        decisionCorrect
      );
    }
  }

  public getAnalytics(symbol: string, marketType: MarketType): UserDecisionAnalytics {
    const decisions = this.repo.getUserDecisions(symbol, marketType, 500);
    const evaluated = decisions.filter((d) => d.status === 'EVALUATED');

    let buyCount = 0;
    let sellCount = 0;
    let holdCount = 0;
    let userCorrect = 0;
    let userNetCum = 0;

    for (const d of decisions) {
      if (d.userDecision === 'BUY') buyCount += 1;
      else if (d.userDecision === 'SELL') sellCount += 1;
      else holdCount += 1;
    }

    let modelWinsOnSame = 0;
    let modelNetOnSame = 0;
    const roundTripCost = 2 * (this.config.tradingCosts.feeRate + this.config.tradingCosts.slippageRate);

    const predsById = this.repo.getPredictionsByIds(evaluated.map((d) => d.predictionId));

    for (const d of evaluated) {
      if (d.decisionCorrect) userCorrect += 1;
      userNetCum += d.netRealizedReturn ?? 0;

      const pred = predsById.get(d.predictionId);
      if (pred && d.actualDirection && d.actualClosePrice !== null) {
        if (pred.predictedDirection === d.actualDirection) modelWinsOnSame += 1;
        const pct = (d.actualClosePrice - pred.currentPrice) / Math.max(1e-12, pred.currentPrice);
        if (pred.predictedDirection === 'UP') modelNetOnSame += pct - roundTripCost;
        else if (pred.predictedDirection === 'DOWN') modelNetOnSame += -pct - roundTripCost;
      }
    }

    const nEval = evaluated.length;
    return {
      totalDecisions: decisions.length,
      evaluatedDecisions: nEval,
      buyCount,
      sellCount,
      holdCount,
      userAccuracy: nEval > 0 ? userCorrect / nEval : 0,
      modelFollowAccuracy: nEval > 0 ? modelWinsOnSame / nEval : 0,
      userNetCumulativeReturn: userNetCum,
      modelOnlyNetReturn: modelNetOnSame,
      alphaOverModel: userNetCum - modelNetOnSame,
    };
  }
}
