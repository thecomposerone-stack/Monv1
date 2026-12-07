import type { MarketType } from '../../core/configuration/config.ts';
import type { DirectionClass, UserDecisionType } from '../market/types.ts';

export interface UserDecisionRecord {
  decisionId: string;
  predictionId: string;
  symbol: string;
  marketType: MarketType;
  horizon: number;
  userDecision: UserDecisionType;
  decisionTimestampUtc: number;
  decisionPrice: number;
  feeRate: number;
  slippageRate: number;
  actualDirection: DirectionClass | null;
  actualClosePrice: number | null;
  grossReturn: number | null;
  netRealizedReturn: number | null;
  decisionCorrect: boolean | null;
  status: 'PENDING' | 'EVALUATED';
}

export interface UserDecisionAnalytics {
  totalDecisions: number;
  evaluatedDecisions: number;
  buyCount: number;
  sellCount: number;
  holdCount: number;
  userAccuracy: number;
  modelFollowAccuracy: number;
  userNetCumulativeReturn: number;
  modelOnlyNetReturn: number;
  alphaOverModel: number;
}
