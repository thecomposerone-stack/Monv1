import { clip, softmax } from '../../core/utilities/math.ts';
import type { DirectionClass } from '../../domain/market/types.ts';

export const DIRECTION_CLASSES: DirectionClass[] = ['UP', 'DOWN', 'SIDEWAYS'];

export interface FtrlConfig {
  alpha: number;
  beta: number;
  l1: number;
  l2: number;
  maxGradNorm: number;
  maxWeightNorm: number;
}

export interface FtrlSerializedState {
  featureDim: number;
  config: FtrlConfig;
  z: number[][];
  n: number[][];
  samplesTrained: number;
  temperature: number;
}

export class FtrlProximalClassifier {
  private readonly featureDim: number;
  private readonly config: FtrlConfig;
  private readonly dimWithBias: number;
  private z: number[][];
  private n: number[][];
  public samplesTrained: number;
  public temperature: number;

  constructor(
    featureDim: number,
    config: FtrlConfig,
    saved?: FtrlSerializedState
  ) {
    this.featureDim = featureDim;
    this.config = config;
    this.dimWithBias = featureDim + 1;
    if (saved && saved.featureDim === featureDim) {
      this.z = saved.z.map((row) => [...row]);
      this.n = saved.n.map((row) => [...row]);
      this.samplesTrained = saved.samplesTrained;
      this.temperature = clip(saved.temperature ?? 1.0, 0.5, 2.5);
    } else {
      this.z = Array.from({ length: 3 }, () => new Array<number>(this.dimWithBias).fill(0));
      this.n = Array.from({ length: 3 }, () => new Array<number>(this.dimWithBias).fill(0));
      this.samplesTrained = 0;
      this.temperature = 1.0;
    }
  }

  private computeWeightsForClass(c: number): number[] {
    const w = new Array<number>(this.dimWithBias);
    const { alpha, beta, l1, l2, maxWeightNorm } = this.config;
    for (let i = 0; i < this.dimWithBias; i++) {
      const zVal = this.z[c][i];
      const effL1 = i === this.dimWithBias - 1 ? 0 : l1;
      if (Math.abs(zVal) <= effL1) {
        w[i] = 0;
      } else {
        const sign = zVal < 0 ? -1 : 1;
        const denom = (beta + Math.sqrt(this.n[c][i])) / alpha + l2;
        w[i] = -((zVal - sign * effL1) / denom);
      }
    }

    let normSq = 0;
    for (let i = 0; i < this.dimWithBias - 1; i++) normSq += w[i] * w[i];
    const norm = Math.sqrt(normSq);
    if (norm > maxWeightNorm) {
      const scale = maxWeightNorm / norm;
      for (let i = 0; i < this.dimWithBias - 1; i++) w[i] *= scale;
    }
    return w;
  }

  private computeRawLogits(features: number[]): number[] {
    const x = this.withBias(features);
    return [0, 1, 2].map((c) => {
      const w = this.computeWeightsForClass(c);
      let dot = 0;
      for (let i = 0; i < this.dimWithBias; i++) dot += w[i] * x[i];
      return dot;
    });
  }

  public predictProba(features: number[]): {
    up: number;
    down: number;
    sideways: number;
    predictedDirection: DirectionClass;
  } {
    const temp = Math.max(0.5, this.temperature);
    const logits = this.computeRawLogits(features).map((v) => v / temp);

    const probs = softmax(logits);
    const [up, down, sideways] = probs;
    let bestIdx = 0;
    if (probs[1] > probs[bestIdx]) bestIdx = 1;
    if (probs[2] > probs[bestIdx]) bestIdx = 2;

    return {
      up,
      down,
      sideways,
      predictedDirection: DIRECTION_CLASSES[bestIdx],
    };
  }

  public update(
    features: number[],
    actualClass: DirectionClass,
    sampleWeight = 1.0
  ): { lossBefore: number; lossAfter: number } {
    const targetIdx = DIRECTION_CLASSES.indexOf(actualClass);
    const x = this.withBias(features);
    const effWeight = clip(sampleWeight, 0.1, 2.0);

    const before = this.predictProba(features);
    const beforeProbs = [before.up, before.down, before.sideways];
    const lossBefore = -Math.log(Math.max(1e-7, beforeProbs[targetIdx]));

    const weights = [0, 1, 2].map((c) => this.computeWeightsForClass(c));
    const { alpha, maxGradNorm } = this.config;

    for (let c = 0; c < 3; c++) {
      const target = c === targetIdx ? 1 : 0;
      const rawGrad = (beforeProbs[c] - target) * effWeight;

      let gradSq = 0;
      for (let i = 0; i < this.dimWithBias; i++) {
        const gi = rawGrad * x[i];
        gradSq += gi * gi;
      }
      const gradNorm = Math.sqrt(gradSq);
      const gradScale = gradNorm > maxGradNorm ? maxGradNorm / gradNorm : 1.0;

      for (let i = 0; i < this.dimWithBias; i++) {
        const g = rawGrad * x[i] * gradScale;
        const nOld = this.n[c][i];
        const nNew = nOld + g * g;
        const sigma = (Math.sqrt(nNew) - Math.sqrt(nOld)) / alpha;
        this.z[c][i] += g - sigma * weights[c][i];
        this.n[c][i] = nNew;
      }
    }

    // Gentle online temperature adaptation after initial warm-up to keep probabilities calibrated
    if (this.samplesTrained >= 25) {
      const rawLogits = this.computeRawLogits(features);
      const pTarget = beforeProbs[targetIdx];
      const expectedTargetLogit =
        rawLogits[0] * beforeProbs[0] +
        rawLogits[1] * beforeProbs[1] +
        rawLogits[2] * beforeProbs[2];
      const tempGrad = (rawLogits[targetIdx] - expectedTargetLogit) / Math.max(0.25, this.temperature * this.temperature);
      // Only nudge when finite & small, moving temperature toward better NLL calibration
      if (Number.isFinite(tempGrad) && Number.isFinite(pTarget)) {
        this.temperature = clip(this.temperature + 0.005 * effWeight * clip(tempGrad, -1, 1), 0.7, 2.0);
      }
    }

    this.samplesTrained += 1;
    const after = this.predictProba(features);
    const afterProbs = [after.up, after.down, after.sideways];
    const lossAfter = -Math.log(Math.max(1e-7, afterProbs[targetIdx]));

    return { lossBefore, lossAfter };
  }

  public clone(): FtrlProximalClassifier {
    return new FtrlProximalClassifier(this.featureDim, this.config, this.serialize());
  }

  public serialize(): FtrlSerializedState {
    return {
      featureDim: this.featureDim,
      config: { ...this.config },
      z: this.z.map((r) => [...r]),
      n: this.n.map((r) => [...r]),
      samplesTrained: this.samplesTrained,
      temperature: this.temperature,
    };
  }

  private withBias(features: number[]): number[] {
    const out = new Array<number>(this.dimWithBias);
    for (let i = 0; i < this.featureDim; i++) {
      const v = features[i] ?? 0;
      out[i] = Number.isFinite(v) ? v : 0;
    }
    out[this.featureDim] = 1.0;
    return out;
  }
}
