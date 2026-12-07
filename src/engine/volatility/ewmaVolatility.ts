export interface EwmaVolatilityState {
  lambda: number;
  variance: number;
  lastTimestampUtc: number;
  observations: number;
}

export class EwmaVolatilityModel {
  private lambda: number;
  private variance: number;
  private lastTimestampUtc: number;
  private observations: number;

  constructor(lambda = 0.94, initialVariance = 0.00004, state?: EwmaVolatilityState) {
    if (state) {
      this.lambda = state.lambda;
      this.variance = state.variance;
      this.lastTimestampUtc = state.lastTimestampUtc;
      this.observations = state.observations;
    } else {
      this.lambda = lambda;
      this.variance = initialVariance;
      this.lastTimestampUtc = 0;
      this.observations = 0;
    }
  }

  public update(hourlyLogReturn: number, timestampUtc: number): number {
    if (!Number.isFinite(hourlyLogReturn)) return this.getHourlyVolatility();
    if (timestampUtc <= this.lastTimestampUtc && this.observations > 0) {
      return this.getHourlyVolatility();
    }
    this.variance =
      this.lambda * this.variance + (1 - this.lambda) * (hourlyLogReturn * hourlyLogReturn);
    this.variance = Math.max(1e-10, Math.min(0.05, this.variance));
    this.lastTimestampUtc = timestampUtc;
    this.observations += 1;
    return this.getHourlyVolatility();
  }

  public getHourlyVolatility(): number {
    return Math.sqrt(Math.max(1e-10, this.variance));
  }

  public computePriceBounds(
    currentPrice: number,
    predictedLogReturn: number,
    horizon: number,
    zScore = 1.645
  ): { lowerBound: number; upperBound: number; horizonSigma: number } {
    const sigma1h = this.getHourlyVolatility();
    const horizonSigma = sigma1h * Math.sqrt(Math.max(1, horizon));
    const lowerLog = predictedLogReturn - zScore * horizonSigma;
    const upperLog = predictedLogReturn + zScore * horizonSigma;
    return {
      lowerBound: currentPrice * Math.exp(lowerLog),
      upperBound: currentPrice * Math.exp(upperLog),
      horizonSigma,
    };
  }

  public serialize(): EwmaVolatilityState {
    return {
      lambda: this.lambda,
      variance: this.variance,
      lastTimestampUtc: this.lastTimestampUtc,
      observations: this.observations,
    };
  }
}
