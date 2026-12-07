import type { MarketType } from '../../core/configuration/config.ts';
import { sha256 } from '../../core/utilities/math.ts';
import type { RegimeEvent, RegimeType } from '../../domain/learning/types.ts';

export class PageHinkleyDetector {
  private readonly delta: number;
  private readonly lambda: number;
  private readonly minSamples: number;
  private mean = 0;
  private cumulativeSum = 0;
  private minCumulativeSum = 0;
  private count = 0;

  constructor(delta = 0.005, lambda = 0.25, minSamples = 24) {
    this.delta = delta;
    this.lambda = lambda;
    this.minSamples = minSamples;
  }

  public update(value: number): { drift: boolean; statistic: number; threshold: number } {
    this.count += 1;
    this.mean += (value - this.mean) / this.count;
    this.cumulativeSum += value - this.mean - this.delta;
    if (this.cumulativeSum < this.minCumulativeSum) {
      this.minCumulativeSum = this.cumulativeSum;
    }
    const phStat = this.cumulativeSum - this.minCumulativeSum;
    const drift = this.count >= this.minSamples && phStat > this.lambda;
    if (drift) {
      this.cumulativeSum = 0;
      this.minCumulativeSum = 0;
      this.count = 0;
      this.mean = value;
    }
    return { drift, statistic: phStat, threshold: this.lambda };
  }
}

export class AdwinDetector {
  private readonly delta: number;
  private readonly minSamples: number;
  private window: number[] = [];
  private readonly maxWindow = 240;

  constructor(delta = 0.05, minSamples = 30) {
    this.delta = delta;
    this.minSamples = minSamples;
  }

  public update(value: number): { drift: boolean; diff: number; threshold: number } {
    this.window.push(value);
    if (this.window.length > this.maxWindow) {
      this.window.shift();
    }
    const n = this.window.length;
    if (n < this.minSamples) {
      return { drift: false, diff: 0, threshold: 0 };
    }

    let totalSum = 0;
    for (const v of this.window) totalSum += v;

    let prefixSum = 0;
    let bestDiff = 0;
    let bestCut = -1;
    let bestEps = 1;

    for (let i = 10; i <= n - 10; i++) {
      prefixSum += this.window[i - 1];
      const n0 = i;
      const n1 = n - i;
      const mean0 = prefixSum / n0;
      const mean1 = (totalSum - prefixSum) / n1;
      const m = 1 / (1 / n0 + 1 / n1);
      const eps = Math.sqrt((1 / (2 * m)) * Math.log(4 / this.delta));
      const diff = Math.abs(mean0 - mean1);
      if (diff > eps && diff > bestDiff) {
        bestDiff = diff;
        bestCut = i;
        bestEps = eps;
      }
    }

    if (bestCut > 0) {
      this.window = this.window.slice(bestCut);
      return { drift: true, diff: bestDiff, threshold: bestEps };
    }

    return { drift: false, diff: bestDiff, threshold: bestEps };
  }
}

export class MarketDriftAndRegimeMonitor {
  private readonly errorPh: PageHinkleyDetector;
  private readonly volPh: PageHinkleyDetector;
  private readonly returnAdwin: AdwinDetector;
  private activeConfidenceMultiplier = 1.0;

  constructor(params?: {
    pageHinkleyDelta?: number;
    pageHinkleyLambda?: number;
    adwinConfidenceDelta?: number;
    minSamplesBeforeDrift?: number;
  }) {
    this.errorPh = new PageHinkleyDetector(
      params?.pageHinkleyDelta ?? 0.005,
      params?.pageHinkleyLambda ?? 0.25,
      params?.minSamplesBeforeDrift ?? 24
    );
    this.volPh = new PageHinkleyDetector(0.001, 0.08, params?.minSamplesBeforeDrift ?? 24);
    this.returnAdwin = new AdwinDetector(params?.adwinConfidenceDelta ?? 0.05, 30);
  }

  public getConfidenceMultiplier(): number {
    return this.activeConfidenceMultiplier;
  }

  public classifyRegime(params: {
    trendStrength: number;
    ewmaVolatility: number;
    realizedVol24h: number;
  }): RegimeType {
    if (params.ewmaVolatility > 0.015 || params.realizedVol24h > 0.018) {
      return 'HIGH_VOL_REGIME';
    }
    if (params.trendStrength > 1.0) return 'BULL_TREND';
    if (params.trendStrength < -1.0) return 'BEAR_TREND';
    return 'SIDEWAYS_LOW_VOL';
  }

  public evaluateObservation(params: {
    timestampUtc: number;
    symbol: string;
    marketType: MarketType;
    hourlyLogReturn: number;
    ewmaVolatility: number;
    predictionBrierError: number | null;
    trendStrength: number;
    realizedVol24h: number;
  }): RegimeEvent | null {
    const returnShift = this.returnAdwin.update(Math.max(-0.2, Math.min(0.2, params.hourlyLogReturn)));
    const volShift = this.volPh.update(params.ewmaVolatility);
    const errShift =
      params.predictionBrierError !== null
        ? this.errorPh.update(params.predictionBrierError)
        : { drift: false, statistic: 0, threshold: 0.25 };

    if (errShift.drift) {
      this.activeConfidenceMultiplier = Math.max(0.55, this.activeConfidenceMultiplier * 0.8);
      return {
        regimeId: sha256(`${params.symbol}:${params.marketType}:${params.timestampUtc}:PH_ERR`),
        timestampUtc: params.timestampUtc,
        symbol: params.symbol,
        marketType: params.marketType,
        regimeType: 'DRIFT_DETECTED',
        detector: 'PAGE_HINKLEY',
        metricName: 'brier_error_ph',
        metricValue: errShift.statistic,
        thresholdValue: errShift.threshold,
        driftDetected: true,
        confidenceMultiplier: this.activeConfidenceMultiplier,
        details: `Prediction error drift detected via Page-Hinkley (stat=${errShift.statistic.toFixed(4)} > ${errShift.threshold})`,
      };
    }

    if (volShift.drift) {
      this.activeConfidenceMultiplier = Math.max(0.65, this.activeConfidenceMultiplier * 0.85);
      return {
        regimeId: sha256(`${params.symbol}:${params.marketType}:${params.timestampUtc}:PH_VOL`),
        timestampUtc: params.timestampUtc,
        symbol: params.symbol,
        marketType: params.marketType,
        regimeType: 'HIGH_VOL_REGIME',
        detector: 'PAGE_HINKLEY',
        metricName: 'ewma_volatility_ph',
        metricValue: volShift.statistic,
        thresholdValue: volShift.threshold,
        driftDetected: true,
        confidenceMultiplier: this.activeConfidenceMultiplier,
        details: `Volatility regime shift detected via Page-Hinkley (vol=${params.ewmaVolatility.toFixed(5)})`,
      };
    }

    if (returnShift.drift) {
      this.activeConfidenceMultiplier = Math.max(0.7, this.activeConfidenceMultiplier * 0.9);
      return {
        regimeId: sha256(`${params.symbol}:${params.marketType}:${params.timestampUtc}:ADWIN_RET`),
        timestampUtc: params.timestampUtc,
        symbol: params.symbol,
        marketType: params.marketType,
        regimeType: 'DRIFT_DETECTED',
        detector: 'ADWIN',
        metricName: 'return_distribution_adwin',
        metricValue: returnShift.diff,
        thresholdValue: returnShift.threshold,
        driftDetected: true,
        confidenceMultiplier: this.activeConfidenceMultiplier,
        details: `Return distribution shift detected via ADWIN (diff=${returnShift.diff.toFixed(5)} > ${returnShift.threshold.toFixed(5)})`,
      };
    }

    this.activeConfidenceMultiplier = Math.min(1.0, this.activeConfidenceMultiplier + 0.02);
    return null;
  }
}
