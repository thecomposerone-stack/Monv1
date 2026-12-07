import type { MarketType } from '../../core/configuration/config.ts';
import type { DirectionClass, PredictionStatus } from '../market/types.ts';

export interface PredictionRecord {
  predictionId: string;
  timestampUtc: number;
  targetTimestampUtc: number;
  symbol: string;
  marketType: MarketType;
  timeframe: '1h';
  currentPrice: number;
  modelVersion: string;
  modelRole: 'CHAMPION' | 'CHALLENGER';
  featureVersion: string;
  inputSnapshotId: string;
  horizon: number;
  predictedDirection: DirectionClass;
  probabilityUp: number;
  probabilityDown: number;
  probabilitySideways: number;
  predictedReturn: number;
  predictedPrice: number;
  lowerPredictionBound: number;
  upperPredictionBound: number;
  confidenceScore: number;
  predictionStatus: PredictionStatus;
  createdAtUtc: number;
}

export interface PredictionOutcome {
  outcomeId: string;
  predictionId: string;
  symbol: string;
  marketType: MarketType;
  horizon: number;
  targetTimestampUtc: number;
  actualClosePrice: number;
  actualLogReturn: number;
  actualPctReturn: number;
  actualDirection: DirectionClass;
  directionalCorrect: boolean;
  priceError: number;
  absPriceError: number;
  returnError: number;
  brierScore: number;
  logLoss: number;
  evaluatedAtUtc: number;
}

export interface PredictionWithOutcome extends PredictionRecord {
  outcome: PredictionOutcome | null;
}
