import type { MarketType } from '../../core/configuration/config.ts';

export const FEATURE_SCHEMA_VERSION = 'features_v1.0.0';

export const FEATURE_NAMES = [
  'log_return_1h',
  'log_return_3h',
  'log_return_6h',
  'log_return_12h',
  'log_return_24h',
  'pct_return_1h',
  'candle_body_ratio',
  'upper_wick_ratio',
  'lower_wick_ratio',
  'high_low_range_pct',
  'consecutive_candle_streak',
  'ema9_dist',
  'ema21_dist',
  'ema50_dist',
  'ema200_dist',
  'ema9_slope',
  'ema21_slope',
  'ema50_slope',
  'trend_strength',
  'rsi_14',
  'macd_line_norm',
  'macd_signal_norm',
  'macd_hist_norm',
  'roc_12',
  'momentum_delta',
  'atr_pct',
  'realized_vol_24h',
  'realized_vol_72h',
  'ewma_volatility',
  'vol_change_ratio',
  'log_volume',
  'relative_volume_24h',
  'volume_change_1h',
  'obv_slope_12h',
  'taker_buy_ratio',
  'open_interest_log',
  'open_interest_change',
  'funding_rate',
  'funding_rate_change',
  'long_short_ratio',
  'taker_buy_sell_ratio_futures',
  'liquidation_volume_log',
  'btc_return_1h',
  'btc_return_6h',
  'btc_volatility_24h',
  'btc_trend_strength',
  'btc_rolling_corr_24h',
  'utc_hour_sin',
  'utc_hour_cos',
  'day_of_week_sin',
  'day_of_week_cos',
  'session_overlap_flag',
] as const;

export type FeatureName = (typeof FEATURE_NAMES)[number];

export interface FeatureSnapshot {
  snapshotId: string;
  timestampUtc: number;
  symbol: string;
  marketType: MarketType;
  featureVersion: string;
  rawValues: Record<FeatureName, number | null>;
  normalizedVector: number[];
  availability: Record<FeatureName, boolean>;
  unavailableFeatures: FeatureName[];
  ewmaVolatility: number;
  isValidForPrediction: boolean;
  validationReason: string | null;
}
