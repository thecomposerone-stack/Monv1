import type { DirectionClass } from '../../domain/market/types.ts';

export interface CalibratorSerializedState {
  binCounts: number[];
  binCorrect: number[];
  binConfidenceSum: number[];
}

export class OnlineProbabilityCalibrator {
  private readonly binCounts: number[];
  private readonly binCorrect: number[];
  private readonly binConfidenceSum: number[];

  constructor(saved?: CalibratorSerializedState) {
    if (
      saved &&
      Array.isArray(saved.binCounts) &&
      saved.binCounts.length === 10 &&
      Array.isArray(saved.binCorrect) &&
      saved.binCorrect.length === 10 &&
      Array.isArray(saved.binConfidenceSum) &&
      saved.binConfidenceSum.length === 10
    ) {
      this.binCounts = [...saved.binCounts];
      this.binCorrect = [...saved.binCorrect];
      this.binConfidenceSum = [...saved.binConfidenceSum];
    } else {
      this.binCounts = new Array<number>(10).fill(0);
      this.binCorrect = new Array<number>(10).fill(0);
      this.binConfidenceSum = new Array<number>(10).fill(0);
    }
  }

  public update(predictedProbs: { up: number; down: number; sideways: number }, actual: DirectionClass): void {
    const entries: Array<[DirectionClass, number]> = [
      ['UP', predictedProbs.up],
      ['DOWN', predictedProbs.down],
      ['SIDEWAYS', predictedProbs.sideways],
    ];
    for (const [cls, p] of entries) {
      if (!Number.isFinite(p)) continue;
      const clamped = Math.min(1, Math.max(0, p));
      const idx = Math.min(9, Math.max(0, Math.floor(clamped * 10)));
      this.binCounts[idx] += 1;
      this.binConfidenceSum[idx] += clamped;
      if (cls === actual) {
        this.binCorrect[idx] += 1;
      }
    }
  }

  public getExpectedCalibrationError(): number {
    const total = this.binCounts.reduce((a, b) => a + b, 0);
    if (total === 0) return 0;
    let ece = 0;
    for (let i = 0; i < 10; i++) {
      if (this.binCounts[i] === 0) continue;
      const avgConf = this.binConfidenceSum[i] / this.binCounts[i];
      const avgAcc = this.binCorrect[i] / this.binCounts[i];
      ece += (this.binCounts[i] / total) * Math.abs(avgAcc - avgConf);
    }
    return ece;
  }

  public suggestTemperatureAdjustment(currentTemperature: number): number {
    const highConfCount = this.binCounts[7] + this.binCounts[8] + this.binCounts[9];
    if (highConfCount < 30) return currentTemperature;
    const highConfCorrect = this.binCorrect[7] + this.binCorrect[8] + this.binCorrect[9];
    const highConfSum =
      this.binConfidenceSum[7] + this.binConfidenceSum[8] + this.binConfidenceSum[9];
    const gap = highConfSum / highConfCount - highConfCorrect / highConfCount;
    if (gap > 0.04) {
      return Math.min(2.0, currentTemperature * 1.02);
    }
    if (gap < -0.04) {
      return Math.max(0.7, currentTemperature * 0.98);
    }
    return currentTemperature;
  }

  public serialize(): CalibratorSerializedState {
    return {
      binCounts: [...this.binCounts],
      binCorrect: [...this.binCorrect],
      binConfidenceSum: [...this.binConfidenceSum],
    };
  }

  public clone(): OnlineProbabilityCalibrator {
    return new OnlineProbabilityCalibrator(this.serialize());
  }
}
