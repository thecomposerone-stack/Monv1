import type { EngineConfig, MarketType } from '../../core/configuration/config.ts';
import { mcNemarChiSquare, sha256 } from '../../core/utilities/math.ts';
import type { MarketRepository } from '../../data/repository/marketRepository.ts';
import { MetricsCalculator } from '../../engine/evaluation/metricsCalculator.ts';
import type { PredictionWithOutcome } from '../prediction/types.ts';
import type { OnlineLearningEngine } from '../learning/onlineLearningEngine.ts';
import type { ChampionChallengerComparison } from './types.ts';

export function alignByTimestampAndHorizon(
  champList: PredictionWithOutcome[],
  chalList: PredictionWithOutcome[]
): { alignedChamp: PredictionWithOutcome[]; alignedChal: PredictionWithOutcome[] } {
  const chalByKey = new Map<string, PredictionWithOutcome>();
  for (const c of chalList) {
    chalByKey.set(`${c.timestampUtc}:${c.horizon}`, c);
  }
  const alignedChamp: PredictionWithOutcome[] = [];
  const alignedChal: PredictionWithOutcome[] = [];
  for (const ch of champList) {
    const mate = chalByKey.get(`${ch.timestampUtc}:${ch.horizon}`);
    if (mate) {
      alignedChamp.push(ch);
      alignedChal.push(mate);
    }
  }
  return { alignedChamp, alignedChal };
}

export function pairedMcNemar(
  alignedChamp: PredictionWithOutcome[],
  alignedChal: PredictionWithOutcome[]
): { championWinsDisagreement: number; challengerWinsDisagreement: number; mcNemarStat: number } {
  let championWinsDisagreement = 0;
  let challengerWinsDisagreement = 0;
  for (let i = 0; i < alignedChamp.length; i++) {
    const champCorrect = alignedChamp[i].outcome?.directionalCorrect ?? false;
    const chalCorrect = alignedChal[i].outcome?.directionalCorrect ?? false;
    if (champCorrect && !chalCorrect) championWinsDisagreement += 1;
    else if (!champCorrect && chalCorrect) challengerWinsDisagreement += 1;
  }
  return {
    championWinsDisagreement,
    challengerWinsDisagreement,
    mcNemarStat: mcNemarChiSquare(championWinsDisagreement, challengerWinsDisagreement),
  };
}

export class ChampionChallengerService {
  private readonly config: EngineConfig;
  private readonly repo: MarketRepository;
  private readonly learningEngine: OnlineLearningEngine;

  constructor(
    config: EngineConfig,
    repo: MarketRepository,
    learningEngine: OnlineLearningEngine
  ) {
    this.config = config;
    this.repo = repo;
    this.learningEngine = learningEngine;
  }

  private findHorizonsWhereChampionSignificantlyWins(
    champAll: PredictionWithOutcome[],
    chalAll: PredictionWithOutcome[]
  ): string[] {
    const minPerHorizonSamples = Math.max(
      20,
      Math.floor(this.config.championChallenger.minEvaluationSamples / 10)
    );
    const offenders: string[] = [];
    for (const h of this.config.horizons) {
      const champH = champAll.filter((p) => p.horizon === h);
      const chalH = chalAll.filter((p) => p.horizon === h);
      const { alignedChamp, alignedChal } = alignByTimestampAndHorizon(champH, chalH);
      if (alignedChamp.length < minPerHorizonSamples) continue;
      const { championWinsDisagreement, challengerWinsDisagreement, mcNemarStat } =
        pairedMcNemar(alignedChamp, alignedChal);
      const championSignificantlyBetterHere =
        championWinsDisagreement > challengerWinsDisagreement &&
        mcNemarStat >= this.config.championChallenger.requiredMcNemarChiSquare;
      if (championSignificantlyBetterHere) {
        offenders.push(
          `H${h} (n=${alignedChamp.length}, champion-wins=${championWinsDisagreement}, challenger-wins=${challengerWinsDisagreement}, chi2=${mcNemarStat.toFixed(3)})`
        );
      }
    }
    return offenders;
  }

  public evaluateAndDecide(
    symbol: string,
    marketType: MarketType,
    horizon: number | null = null,
    autoAct = true
  ): ChampionChallengerComparison {
    const pair = this.learningEngine.getOrLoadPairModels(symbol, marketType);
    const champAll = this.repo.getEvaluatedPredictionsChronological(
      symbol,
      marketType,
      pair.champion.modelVersion,
      2000
    );
    const chalAll = this.repo.getEvaluatedPredictionsChronological(
      symbol,
      marketType,
      pair.challenger.modelVersion,
      2000
    );

    const filterHorizon = (list: PredictionWithOutcome[]) =>
      horizon === null ? list : list.filter((p) => p.horizon === horizon);

    const champFiltered = filterHorizon(champAll);
    const chalFiltered = filterHorizon(chalAll);

    const { alignedChamp, alignedChal } = alignByTimestampAndHorizon(champFiltered, chalFiltered);

    const championMetrics = MetricsCalculator.compute(
      `Champion (${pair.champion.modelVersion})`,
      alignedChamp,
      this.config.tradingCosts.feeRate,
      this.config.tradingCosts.slippageRate
    );
    const challengerMetrics = MetricsCalculator.compute(
      `Challenger (${pair.challenger.modelVersion})`,
      alignedChal,
      this.config.tradingCosts.feeRate,
      this.config.tradingCosts.slippageRate
    );

    const windowStartUtc = alignedChamp.length > 0 ? alignedChamp[0].timestampUtc : 0;
    const windowEndUtc =
      alignedChamp.length > 0 ? alignedChamp[alignedChamp.length - 1].timestampUtc : 0;
    const sampleCount = alignedChamp.length;

    let decision: ChampionChallengerComparison['decision'] = 'HOLD_INSUFFICIENT_DATA';
    let reason = `Need at least ${this.config.championChallenger.minEvaluationSamples} matched out-of-sample predictions (have ${sampleCount}).`;

    if (sampleCount >= this.config.championChallenger.minEvaluationSamples) {
      const logLossDelta = challengerMetrics.logLoss - championMetrics.logLoss;
      const brierDelta = challengerMetrics.brierScore - championMetrics.brierScore;
      const accDelta = challengerMetrics.directionalAccuracy - championMetrics.directionalAccuracy;

      const { championWinsDisagreement, challengerWinsDisagreement, mcNemarStat } =
        pairedMcNemar(alignedChamp, alignedChal);
      const challengerStatisticallyBetter =
        challengerWinsDisagreement > championWinsDisagreement &&
        mcNemarStat >= this.config.championChallenger.requiredMcNemarChiSquare;
      const significanceNote = `McNemar chi2=${mcNemarStat.toFixed(3)} (need >=${this.config.championChallenger.requiredMcNemarChiSquare}), disagreements: champion-wins=${championWinsDisagreement}, challenger-wins=${challengerWinsDisagreement}`;

      if (
        championMetrics.logLoss > 1.0986 + this.config.championChallenger.autoRollbackLogLossSpike &&
        autoAct
      ) {
        const rb = this.learningEngine.rollbackChampion(
          symbol,
          marketType,
          `Champion logLoss spiked to ${championMetrics.logLoss.toFixed(4)}`
        );
        if (rb) {
          decision = 'ROLLED_BACK';
          reason = `Auto-rolled back from ${rb.rolledBackFrom} to ${rb.restoredVersion} due to logLoss degradation (${championMetrics.logLoss.toFixed(4)}).`;
        }
      }

      if (decision !== 'ROLLED_BACK') {
        const improvesProbabilities =
          logLossDelta <= this.config.championChallenger.maxAllowedLogLossIncrease &&
          brierDelta <= 0;
        const maintainsAccuracy = accDelta >= this.config.championChallenger.minRequiredAccuracyDelta;

        const horizonOffenders =
          horizon === null && improvesProbabilities && maintainsAccuracy && challengerStatisticallyBetter
            ? this.findHorizonsWhereChampionSignificantlyWins(champAll, chalAll)
            : [];

        if (
          improvesProbabilities &&
          maintainsAccuracy &&
          challengerStatisticallyBetter &&
          horizonOffenders.length === 0
        ) {
          if (autoAct && horizon === null) {
            this.learningEngine.promoteChallenger(
              symbol,
              marketType,
              `Outperformed Champion out-of-sample (ΔLogLoss=${logLossDelta.toFixed(4)}, ΔBrier=${brierDelta.toFixed(4)}, ΔAcc=${(accDelta * 100).toFixed(2)}%, ${significanceNote})`
            );
          }
          decision = 'PROMOTED';
          reason = `Challenger beat Champion on identical ${sampleCount}-sample out-of-sample window (ΔLogLoss=${logLossDelta.toFixed(4)}, ΔBrier=${brierDelta.toFixed(4)}, ΔAcc=${(accDelta * 100).toFixed(2)}%); ${significanceNote}.`;
        } else if (
          improvesProbabilities &&
          maintainsAccuracy &&
          challengerStatisticallyBetter &&
          horizonOffenders.length > 0
        ) {
          decision = 'REJECTED';
          reason = `Challenger wins on the pooled H1-H10 evaluation (${significanceNote}), but is significantly WORSE than Champion on specific individual horizon(s): ${horizonOffenders.join('; ')}. A pooled aggregate must not substitute for independent per-horizon validation, so promotion is blocked. Holding Champion.`;
        } else if (improvesProbabilities && maintainsAccuracy && !challengerStatisticallyBetter) {
          decision = 'REJECTED';
          reason = `Challenger looked better on raw metrics (ΔLogLoss=${logLossDelta.toFixed(4)}, ΔBrier=${brierDelta.toFixed(4)}, ΔAcc=${(accDelta * 100).toFixed(2)}%) but the edge is NOT statistically significant and may be noise: ${significanceNote}. Holding Champion.`;
        } else {
          decision = 'REJECTED';
          reason = `Challenger rejected: ΔLogLoss=${logLossDelta.toFixed(4)}, ΔBrier=${brierDelta.toFixed(4)}, ΔAcc=${(accDelta * 100).toFixed(2)}% did not satisfy strict improvement criteria (${significanceNote}).`;
        }
      }
    }

    const comparison: ChampionChallengerComparison = {
      evaluationId: sha256(
        `${symbol}:${marketType}:${horizon ?? 'ALL'}:${pair.champion.modelVersion}:${pair.challenger.modelVersion}:${Date.now()}`
      ),
      timestampUtc: Date.now(),
      symbol,
      marketType,
      horizon,
      championVersion: pair.champion.modelVersion,
      challengerVersion: pair.challenger.modelVersion,
      windowStartUtc,
      windowEndUtc,
      sampleCount,
      championMetrics,
      challengerMetrics,
      decision,
      reason,
    };

    if (horizon === null) {
      this.repo.insertModelEvaluation(comparison);
    }

    return comparison;
  }
}
