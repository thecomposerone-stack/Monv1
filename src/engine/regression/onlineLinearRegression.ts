import { clip } from '../../core/utilities/math.ts';

export interface OnlineRegressionConfig {
  learningRate: number;
  l2: number;
  maxGradNorm: number;
  maxReturnClip: number;
}

export interface OnlineRegressionSerialized {
  featureDim: number;
  config: OnlineRegressionConfig;
  weights: number[];
  sqGradAccum: number[];
  samplesTrained: number;
}

export class OnlineLinearRegression {
  private readonly featureDim: number;
  private readonly config: OnlineRegressionConfig;
  private readonly dimWithBias: number;
  private weights: number[];
  private sqGradAccum: number[];
  public samplesTrained: number;

  constructor(
    featureDim: number,
    config: OnlineRegressionConfig,
    saved?: OnlineRegressionSerialized
  ) {
    this.featureDim = featureDim;
    this.config = config;
    this.dimWithBias = featureDim + 1;
    if (saved && saved.featureDim === featureDim) {
      this.weights = [...saved.weights];
      this.sqGradAccum = [...saved.sqGradAccum];
      this.samplesTrained = saved.samplesTrained;
    } else {
      this.weights = new Array<number>(this.dimWithBias).fill(0);
      this.sqGradAccum = new Array<number>(this.dimWithBias).fill(1.0);
      this.samplesTrained = 0;
    }
  }

  public predictLogReturn(features: number[]): number {
    let sum = this.weights[this.featureDim];
    for (let i = 0; i < this.featureDim; i++) {
      const x = features[i] ?? 0;
      if (Number.isFinite(x)) {
        sum += this.weights[i] * x;
      }
    }
    return clip(sum, -this.config.maxReturnClip, this.config.maxReturnClip);
  }

  public predictPrice(currentPrice: number, features: number[]): {
    predictedLogReturn: number;
    predictedPctReturn: number;
    predictedPrice: number;
    predictedPriceChange: number;
  } {
    const predictedLogReturn = this.predictLogReturn(features);
    const predictedPrice = currentPrice * Math.exp(predictedLogReturn);
    return {
      predictedLogReturn,
      predictedPctReturn: Math.exp(predictedLogReturn) - 1,
      predictedPrice,
      predictedPriceChange: predictedPrice - currentPrice,
    };
  }

  public update(
    features: number[],
    actualLogReturn: number,
    sampleWeight = 1.0,
    horizon = 1
  ): { squaredErrorBefore: number; squaredErrorAfter: number } {
    const target = clip(actualLogReturn, -this.config.maxReturnClip, this.config.maxReturnClip);
    const predBefore = this.predictLogReturn(features);
    const error = predBefore - target;
    const squaredErrorBefore = error * error;

    const effWeight = clip(sampleWeight, 0.1, 2.0);
    const x = new Array<number>(this.dimWithBias);
    for (let i = 0; i < this.featureDim; i++) {
      const v = features[i] ?? 0;
      x[i] = Number.isFinite(v) ? v : 0;
    }
    x[this.featureDim] = 1.0;

    // Horizon-scaled Huber delta: cumulative h-hour volatility scales as sqrt(h)
    const huberDelta = 0.03 * Math.sqrt(Math.max(1, horizon));
    const dLoss =
      Math.abs(error) <= huberDelta ? error : huberDelta * Math.sign(error);

    let gradSq = 0;
    const grads = new Array<number>(this.dimWithBias);
    for (let i = 0; i < this.dimWithBias; i++) {
      const regTerm = i === this.dimWithBias - 1 ? 0 : this.config.l2 * this.weights[i];
      grads[i] = effWeight * (dLoss * x[i] + regTerm);
      gradSq += grads[i] * grads[i];
    }
    const gradNorm = Math.sqrt(gradSq);
    const scale = gradNorm > this.config.maxGradNorm ? this.config.maxGradNorm / gradNorm : 1.0;

    for (let i = 0; i < this.dimWithBias; i++) {
      const g = grads[i] * scale;
      this.sqGradAccum[i] += g * g;
      const lr = this.config.learningRate / Math.sqrt(this.sqGradAccum[i]);
      this.weights[i] = clip(this.weights[i] - lr * g, -5.0, 5.0);
    }

    this.samplesTrained += 1;
    const predAfter = this.predictLogReturn(features);
    const errAfter = predAfter - target;
    return {
      squaredErrorBefore,
      squaredErrorAfter: errAfter * errAfter,
    };
  }

  public clone(): OnlineLinearRegression {
    return new OnlineLinearRegression(this.featureDim, this.config, this.serialize());
  }

  public serialize(): OnlineRegressionSerialized {
    return {
      featureDim: this.featureDim,
      config: { ...this.config },
      weights: [...this.weights],
      sqGradAccum: [...this.sqGradAccum],
      samplesTrained: this.samplesTrained,
    };
  }
}
