import { safeDivide } from '../../core/utilities/math.ts';
import type { PerformanceMetrics } from '../../domain/learning/types.ts';
import type { DirectionClass } from '../../domain/market/types.ts';
import type { PredictionWithOutcome } from '../../domain/prediction/types.ts';
import { OnlineProbabilityCalibrator } from '../calibration/calibrator.ts';
import { DIRECTION_CLASSES } from '../classifier/ftrlClassifier.ts';

export class MetricsCalculator {
  public static compute(
    scopeLabel: string,
    items: PredictionWithOutcome[],
    feeRate = 0.001,
    slippageRate = 0.0002,
    highConfidenceThreshold = 0.6
  ): PerformanceMetrics {
    const evaluated = items.filter((item) => item.outcome !== null);
    const n = evaluated.length;

    if (n === 0) {
      return {
        scopeLabel,
        sampleCount: 0,
        directionalAccuracy: 0,
        balancedAccuracy: 0,
        macroPrecision: 0,
        macroRecall: 0,
        macroF1: 0,
        brierScore: 0,
        logLoss: 0,
        calibrationError: 0,
        maePrice: 0,
        rmsePrice: 0,
        maeReturn: 0,
        maxDrawdown: 0,
        feeAdjustedReturn: 0,
        baselineMajorityAccuracy: 0,
        baselinePersistenceAccuracy: 0,
        highConfidenceThreshold,
        highConfidenceSampleCount: 0,
        feeAdjustedReturnHighConfidence: 0,
        highConfidenceMaxDrawdown: 0,
      };
    }

    let dirCorrect = 0;
    let brierSum = 0;
    let logLossSum = 0;
    let absPriceErrSum = 0;
    let sqPriceErrSum = 0;
    let absRetErrSum = 0;

    const tp: Record<DirectionClass, number> = { UP: 0, DOWN: 0, SIDEWAYS: 0 };
    const fp: Record<DirectionClass, number> = { UP: 0, DOWN: 0, SIDEWAYS: 0 };
    const fn: Record<DirectionClass, number> = { UP: 0, DOWN: 0, SIDEWAYS: 0 };
    const actualCounts: Record<DirectionClass, number> = { UP: 0, DOWN: 0, SIDEWAYS: 0 };

    const calibrator = new OnlineProbabilityCalibrator();

    const chrono = [...evaluated].sort((a, b) => a.timestampUtc - b.timestampUtc);
    let equity = 1.0;
    let peakEquity = 1.0;
    let maxDrawdown = 0;
    let persistenceCorrect = 0;
    let persistenceEligible = 0;
    const prevActualByHorizon = new Map<number, DirectionClass>();
    const outcomesByTarget = [...evaluated].sort(
      (a, b) => a.outcome!.targetTimestampUtc - b.outcome!.targetTimestampUtc
    );
    let availableOutcomeIndex = 0;
    const roundTripCost = 2 * (feeRate + slippageRate);

    let hcEquity = 1.0;
    let hcPeakEquity = 1.0;
    let hcMaxDrawdown = 0;
    let highConfidenceSampleCount = 0;

    for (const item of chrono) {
      const out = item.outcome!;
      if (out.directionalCorrect) dirCorrect += 1;
      brierSum += out.brierScore;
      logLossSum += out.logLoss;
      absPriceErrSum += out.absPriceError;
      sqPriceErrSum += out.priceError * out.priceError;
      absRetErrSum += Math.abs(out.returnError);

      actualCounts[out.actualDirection] += 1;
      if (item.predictedDirection === out.actualDirection) {
        tp[out.actualDirection] += 1;
      } else {
        fp[item.predictedDirection] += 1;
        fn[out.actualDirection] += 1;
      }

      calibrator.update(
        {
          up: item.probabilityUp,
          down: item.probabilityDown,
          sideways: item.probabilitySideways,
        },
        out.actualDirection
      );

      while (
        availableOutcomeIndex < outcomesByTarget.length &&
        outcomesByTarget[availableOutcomeIndex].outcome!.targetTimestampUtc < item.timestampUtc
      ) {
        const candidate = outcomesByTarget[availableOutcomeIndex];
        if (candidate.timestampUtc < item.timestampUtc) {
          prevActualByHorizon.set(candidate.horizon, candidate.outcome!.actualDirection);
        }
        availableOutcomeIndex += 1;
      }
      const prevSameHorizonDir = prevActualByHorizon.get(item.horizon);
      if (prevSameHorizonDir !== undefined) {
        persistenceEligible += 1;
        if (prevSameHorizonDir === out.actualDirection) {
          persistenceCorrect += 1;
        }
      }

      if (item.predictedDirection === 'UP') {
        const tradeRet = out.actualPctReturn - roundTripCost;
        equity *= Math.max(0.01, 1 + tradeRet);
      } else if (item.predictedDirection === 'DOWN') {
        const tradeRet = -out.actualPctReturn - roundTripCost;
        equity *= Math.max(0.01, 1 + tradeRet);
      }
      if (equity > peakEquity) peakEquity = equity;
      const dd = safeDivide(peakEquity - equity, peakEquity);
      if (dd > maxDrawdown) maxDrawdown = dd;

      if (item.confidenceScore >= highConfidenceThreshold) {
        highConfidenceSampleCount += 1;
        if (item.predictedDirection === 'UP') {
          const tradeRet = out.actualPctReturn - roundTripCost;
          hcEquity *= Math.max(0.01, 1 + tradeRet);
        } else if (item.predictedDirection === 'DOWN') {
          const tradeRet = -out.actualPctReturn - roundTripCost;
          hcEquity *= Math.max(0.01, 1 + tradeRet);
        }
        if (hcEquity > hcPeakEquity) hcPeakEquity = hcEquity;
        const hcDd = safeDivide(hcPeakEquity - hcEquity, hcPeakEquity);
        if (hcDd > hcMaxDrawdown) hcMaxDrawdown = hcDd;
      }
    }

    let precisionSum = 0;
    let recallSum = 0;
    let f1Sum = 0;
    let activeClasses = 0;
    for (const cls of DIRECTION_CLASSES) {
      const p = safeDivide(tp[cls], tp[cls] + fp[cls]);
      const r = safeDivide(tp[cls], tp[cls] + fn[cls]);
      const f1 = safeDivide(2 * p * r, p + r);
      if (actualCounts[cls] > 0 || tp[cls] + fp[cls] > 0) {
        precisionSum += p;
        recallSum += r;
        f1Sum += f1;
        activeClasses += 1;
      }
    }

    const denomClasses = Math.max(1, activeClasses);
    const majorityCount = Math.max(actualCounts.UP, actualCounts.DOWN, actualCounts.SIDEWAYS);

    return {
      scopeLabel,
      sampleCount: n,
      directionalAccuracy: dirCorrect / n,
      balancedAccuracy: recallSum / denomClasses,
      macroPrecision: precisionSum / denomClasses,
      macroRecall: recallSum / denomClasses,
      macroF1: f1Sum / denomClasses,
      brierScore: brierSum / n,
      logLoss: logLossSum / n,
      calibrationError: calibrator.getExpectedCalibrationError(),
      maePrice: absPriceErrSum / n,
      rmsePrice: Math.sqrt(sqPriceErrSum / n),
      maeReturn: absRetErrSum / n,
      maxDrawdown,
      feeAdjustedReturn: equity - 1,
      baselineMajorityAccuracy: majorityCount / n,
      baselinePersistenceAccuracy: persistenceEligible > 0 ? persistenceCorrect / persistenceEligible : 0,
      highConfidenceThreshold,
      highConfidenceSampleCount,
      feeAdjustedReturnHighConfidence: hcEquity - 1,
      highConfidenceMaxDrawdown: hcMaxDrawdown,
    };
  }
}
