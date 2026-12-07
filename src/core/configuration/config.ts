import path from 'path';

export type MarketType = 'SPOT' | 'FUTURES';

export interface EngineConfig {
  symbols: string[];
  marketTypes: MarketType[];
  timeframe: '1h';
  horizons: number[];
  sidewaysReturnThreshold: number;
  historicalTargetHours: number;
  historicalPreferredHours: number;
  inMemoryCandleWindow: number;
  ftrl: {
    alpha: number;
    beta: number;
    l1: number;
    l2: number;
    maxGradNorm: number;
    maxWeightNorm: number;
  };
  regression: {
    learningRate: number;
    l2: number;
    maxGradNorm: number;
    maxReturnClip: number;
  };
  ewma: {
    lambda: number;
    initialVariance: number;
    intervalZScore: number;
  };
  drift: {
    pageHinkleyDelta: number;
    pageHinkleyLambda: number;
    adwinConfidenceDelta: number;
    minSamplesBeforeDrift: number;
  };
  championChallenger: {
    minEvaluationSamples: number;
    maxAllowedLogLossIncrease: number;
    minRequiredAccuracyDelta: number;
    autoRollbackLogLossSpike: number;
    requiredMcNemarChiSquare: number;
  };
  tradingCosts: {
    feeRate: number;
    slippageRate: number;
    maxConcurrentPositions: number;
    fundingRatePer8h: number;
  };
  paths: {
    baseFilesDir: string;
    dbPath: string;
    modelsDir: string;
    datasetsDir: string;
    exportsDir: string;
    checkpointsDir: string;
  };
}

export function createDefaultConfig(baseDir = process.cwd()): EngineConfig {
  const filesDir = path.resolve(baseDir, 'files');
  return {
    symbols: ['BTCUSDT', 'ETHUSDT'],
    marketTypes: ['SPOT', 'FUTURES'],
    timeframe: '1h',
    horizons: [1, 2, 3, 4, 5, 6, 7, 8, 9, 10],
    sidewaysReturnThreshold: 0.002,
    historicalTargetHours: 17520,
    historicalPreferredHours: 26280,
    inMemoryCandleWindow: 300,
    ftrl: {
      alpha: 0.06,
      beta: 1.0,
      l1: 0.0005,
      l2: 0.01,
      maxGradNorm: 2.0,
      maxWeightNorm: 15.0,
    },
    regression: {
      learningRate: 0.025,
      l2: 0.005,
      maxGradNorm: 0.5,
      maxReturnClip: 0.25,
    },
    ewma: {
      lambda: 0.94,
      initialVariance: 0.00004,
      intervalZScore: 1.645,
    },
    drift: {
      pageHinkleyDelta: 0.005,
      pageHinkleyLambda: 0.25,
      adwinConfidenceDelta: 0.05,
      minSamplesBeforeDrift: 24,
    },
    championChallenger: {
      minEvaluationSamples: 300,
      maxAllowedLogLossIncrease: -0.005,
      minRequiredAccuracyDelta: 0.0,
      autoRollbackLogLossSpike: 0.18,
      requiredMcNemarChiSquare: 3.841,
    },
    tradingCosts: {
      feeRate: 0.001,
      slippageRate: 0.0002,
      maxConcurrentPositions: 10,
      fundingRatePer8h: 0.0001,
    },
    paths: {
      baseFilesDir: filesDir,
      dbPath: path.join(filesDir, 'datasets', 'engine.db'),
      modelsDir: path.join(filesDir, 'models'),
      datasetsDir: path.join(filesDir, 'datasets'),
      exportsDir: path.join(filesDir, 'exports'),
      checkpointsDir: path.join(filesDir, 'checkpoints'),
    },
  };
}
