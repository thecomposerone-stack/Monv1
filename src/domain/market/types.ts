import type { MarketType } from '../../core/configuration/config.ts';

export type DirectionClass = 'UP' | 'DOWN' | 'SIDEWAYS';

export type PredictionStatus =
  | 'PENDING'
  | 'PARTIALLY_EVALUATED'
  | 'COMPLETED'
  | 'INVALIDATED_BY_DATA_QUALITY';

export type UserDecisionType = 'BUY' | 'SELL' | 'HOLD';

export type DataQualityFlag =
  | 'OK'
  | 'SPOT_OK'
  | 'FUTURES_OK'
  | 'OPEN_INTEREST_UNAVAILABLE'
  | 'FUNDING_UNAVAILABLE'
  | 'LS_RATIO_UNAVAILABLE'
  | 'TAKER_LS_UNAVAILABLE'
  | 'LIQUIDATION_UNAVAILABLE'
  | 'GAP_DETECTED'
  | 'OHLC_INVALID'
  | 'INSUFFICIENT_HISTORY';

export interface MarketCandle {
  timestampUtc: number;
  symbol: string;
  marketType: MarketType;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  quoteVolume: number;
  tradeCount: number;
  takerBuyVolume: number;
  takerBuyQuoteVolume: number;
  openInterest: number | null;
  fundingRate: number | null;
  longShortRatio: number | null;
  liquidationData: number | null;
  dataQualityFlags: DataQualityFlag[];
}

export interface MarketSnapshot {
  symbol: string;
  marketType: MarketType;
  lastPrice: number;
  bidPrice: number | null;
  askPrice: number | null;
  volume24h: number | null;
  openInterest: number | null;
  fundingRate: number | null;
  timestampUtc: number;
}

export interface ConnectionHealth {
  channel: 'SPOT_WS' | 'FUTURES_WS' | 'SPOT_REST' | 'FUTURES_REST';
  status: 'CONNECTED' | 'CONNECTING' | 'DISCONNECTED' | 'ERROR';
  lastMessageUtc: number | null;
  lastReconnectUtc: number | null;
  reconnectCount: number;
  duplicateCount: number;
  lastError: string | null;
  uptimeStartUtc: number | null;
}

export interface SyncState {
  symbol: string;
  marketType: MarketType;
  lastSyncedTimestampUtc: number;
  earliestTimestampUtc: number | null;
  totalCandles: number;
  missingCount: number;
  status: 'IDLE' | 'SYNCING' | 'READY' | 'ERROR';
  lastError: string | null;
  updatedAtUtc: number;
}
