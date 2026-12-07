import type { MarketType } from '../../core/configuration/config.ts';
import { getTradingSession, HOUR_MS } from '../../core/time/timeUtils.ts';
import { clip, safeDivide, sha256 } from '../../core/utilities/math.ts';
import type { MarketCandle } from '../market/types.ts';
import {
  FEATURE_NAMES,
  FEATURE_SCHEMA_VERSION,
  type FeatureName,
  type FeatureSnapshot,
} from './types.ts';

export class RunningNormalizationStats {
  public count: number[];
  public mean: number[];
  public m2: number[];

  constructor(dim: number = FEATURE_NAMES.length, state?: { count: number[]; mean: number[]; m2: number[] }) {
    if (state && state.count.length === dim) {
      this.count = [...state.count];
      this.mean = [...state.mean];
      this.m2 = [...state.m2];
    } else {
      this.count = new Array(dim).fill(0);
      this.mean = new Array(dim).fill(0);
      this.m2 = new Array(dim).fill(0);
    }
  }

  public update(rawValues: Record<FeatureName, number | null>, availability: Record<FeatureName, boolean>): void {
    for (let i = 0; i < FEATURE_NAMES.length; i++) {
      const name = FEATURE_NAMES[i];
      if (!availability[name]) continue;
      const x = rawValues[name];
      if (x === null || !Number.isFinite(x)) continue;
      this.count[i] += 1;
      const delta = x - this.mean[i];
      this.mean[i] += delta / this.count[i];
      const delta2 = x - this.mean[i];
      this.m2[i] += delta * delta2;
    }
  }

  public normalize(
    rawValues: Record<FeatureName, number | null>,
    availability: Record<FeatureName, boolean>
  ): number[] {
    const out = new Array<number>(FEATURE_NAMES.length);
    for (let i = 0; i < FEATURE_NAMES.length; i++) {
      const name = FEATURE_NAMES[i];
      if (!availability[name]) {
        out[i] = 0;
        continue;
      }
      const x = rawValues[name];
      if (x === null || !Number.isFinite(x)) {
        out[i] = 0;
        continue;
      }
      const n = this.count[i];
      if (n < 5) {
        out[i] = clip(x, -5, 5);
        continue;
      }
      const variance = this.m2[i] / Math.max(1, n - 1);
      const std = Math.sqrt(Math.max(1e-8, variance));
      out[i] = clip((x - this.mean[i]) / std, -6, 6);
    }
    return out;
  }

  public clone(): RunningNormalizationStats {
    return new RunningNormalizationStats(this.count.length, this.serialize());
  }

  public serialize(): { count: number[]; mean: number[]; m2: number[] } {
    return {
      count: [...this.count],
      mean: [...this.mean],
      m2: [...this.m2],
    };
  }
}

export class FeatureEngineer {
  private readonly ewmaLambda: number;

  constructor(ewmaLambda = 0.94) {
    this.ewmaLambda = ewmaLambda;
  }

  public computeLatestSnapshot(params: {
    symbol: string;
    marketType: MarketType;
    symbolCandles: MarketCandle[];
    btcCandles?: MarketCandle[];
    normalizer: RunningNormalizationStats;
  }): FeatureSnapshot {
    const { symbol, marketType, symbolCandles, btcCandles, normalizer } = params;
    const n = symbolCandles.length;

    const emptyRaw = {} as Record<FeatureName, number | null>;
    const emptyAvail = {} as Record<FeatureName, boolean>;
    for (const f of FEATURE_NAMES) {
      emptyRaw[f] = null;
      emptyAvail[f] = false;
    }

    if (n === 0) {
      return {
        snapshotId: sha256(`${symbol}:${marketType}:empty:${Date.now()}`),
        timestampUtc: 0,
        symbol,
        marketType,
        featureVersion: FEATURE_SCHEMA_VERSION,
        rawValues: emptyRaw,
        normalizedVector: new Array(FEATURE_NAMES.length).fill(0),
        availability: emptyAvail,
        unavailableFeatures: [...FEATURE_NAMES],
        ewmaVolatility: 0,
        isValidForPrediction: false,
        validationReason: 'No historical candles available',
      };
    }

    const last = symbolCandles[n - 1];
    const targetTs = last.timestampUtc;
    const causalBtc = (btcCandles ?? []).filter((c) => c.timestampUtc <= targetTs);

    if (n < 201) {
      return {
        snapshotId: sha256(`${symbol}:${marketType}:${targetTs}:${FEATURE_SCHEMA_VERSION}`),
        timestampUtc: targetTs,
        symbol,
        marketType,
        featureVersion: FEATURE_SCHEMA_VERSION,
        rawValues: emptyRaw,
        normalizedVector: new Array(FEATURE_NAMES.length).fill(0),
        availability: emptyAvail,
        unavailableFeatures: [...FEATURE_NAMES],
        ewmaVolatility: 0,
        isValidForPrediction: false,
        validationReason: `Insufficient history (${n}/201 hourly candles required)`,
      };
    }

    for (let i = n - 24; i < n; i++) {
      const c = symbolCandles[i];
      if (c.close <= 0 || c.open <= 0 || c.high < c.low || c.dataQualityFlags.includes('OHLC_INVALID')) {
        return {
          snapshotId: sha256(`${symbol}:${marketType}:${targetTs}:${FEATURE_SCHEMA_VERSION}`),
          timestampUtc: targetTs,
          symbol,
          marketType,
          featureVersion: FEATURE_SCHEMA_VERSION,
          rawValues: emptyRaw,
          normalizedVector: new Array(FEATURE_NAMES.length).fill(0),
          availability: emptyAvail,
          unavailableFeatures: [...FEATURE_NAMES],
          ewmaVolatility: 0,
          isValidForPrediction: false,
          validationReason: `Invalid OHLC detected at ${new Date(c.timestampUtc).toISOString()}`,
        };
      }
      if (i > n - 24 && c.timestampUtc - symbolCandles[i - 1].timestampUtc !== HOUR_MS) {
        return {
          snapshotId: sha256(`${symbol}:${marketType}:${targetTs}:${FEATURE_SCHEMA_VERSION}`),
          timestampUtc: targetTs,
          symbol,
          marketType,
          featureVersion: FEATURE_SCHEMA_VERSION,
          rawValues: emptyRaw,
          normalizedVector: new Array(FEATURE_NAMES.length).fill(0),
          availability: emptyAvail,
          unavailableFeatures: [...FEATURE_NAMES],
          ewmaVolatility: 0,
          isValidForPrediction: false,
          validationReason: `Missing candle gap before ${new Date(c.timestampUtc).toISOString()}`,
        };
      }
    }

    const closes = symbolCandles.map((c) => c.close);
    const highs = symbolCandles.map((c) => c.high);
    const lows = symbolCandles.map((c) => c.low);
    const volumes = symbolCandles.map((c) => c.volume);

    const logReturns: number[] = [];
    for (let i = 1; i < n; i++) {
      logReturns.push(Math.log(Math.max(1e-12, closes[i]) / Math.max(1e-12, closes[i - 1])));
    }

    const cNow = last;
    const logReturn1h = Math.log(closes[n - 1] / closes[n - 2]);
    const logReturn3h = Math.log(closes[n - 1] / closes[n - 4]);
    const logReturn6h = Math.log(closes[n - 1] / closes[n - 7]);
    const logReturn12h = Math.log(closes[n - 1] / closes[n - 13]);
    const logReturn24h = Math.log(closes[n - 1] / closes[n - 25]);
    const pctReturn1h = safeDivide(closes[n - 1] - closes[n - 2], closes[n - 2]);

    const range = Math.max(1e-12, cNow.high - cNow.low);
    const bodySigned = cNow.close - cNow.open;
    const candleBodyRatio = safeDivide(bodySigned, range);
    const upperWick = cNow.high - Math.max(cNow.open, cNow.close);
    const lowerWick = Math.min(cNow.open, cNow.close) - cNow.low;
    const upperWickRatio = safeDivide(upperWick, range);
    const lowerWickRatio = safeDivide(lowerWick, range);
    const highLowRangePct = safeDivide(range, cNow.close);

    let streak = 0;
    const lastDir = cNow.close >= cNow.open ? 1 : -1;
    for (let i = n - 1; i >= 0; i--) {
      const dir = symbolCandles[i].close >= symbolCandles[i].open ? 1 : -1;
      if (dir === lastDir) streak += dir;
      else break;
    }

    const ema9Series = this.computeEmaSeries(closes, 9);
    const ema21Series = this.computeEmaSeries(closes, 21);
    const ema50Series = this.computeEmaSeries(closes, 50);
    const ema200Series = this.computeEmaSeries(closes, 200);

    const ema9 = ema9Series[n - 1];
    const ema21 = ema21Series[n - 1];
    const ema50 = ema50Series[n - 1];
    const ema200 = ema200Series[n - 1];

    const ema9Dist = safeDivide(cNow.close - ema9, ema9);
    const ema21Dist = safeDivide(cNow.close - ema21, ema21);
    const ema50Dist = safeDivide(cNow.close - ema50, ema50);
    const ema200Dist = safeDivide(cNow.close - ema200, ema200);

    const ema9Slope = safeDivide(ema9 - ema9Series[n - 4], ema9Series[n - 4]);
    const ema21Slope = safeDivide(ema21 - ema21Series[n - 4], ema21Series[n - 4]);
    const ema50Slope = safeDivide(ema50 - ema50Series[n - 7], ema50Series[n - 7]);

    const atr14 = this.computeAtr(highs, lows, closes, 14);
    const atrPct = safeDivide(atr14, cNow.close);
    const trendStrength = safeDivide(ema9 - ema50, Math.max(1e-12, atr14));

    const realizedVol24h = this.stdDev(logReturns.slice(-24));
    const realizedVol72h = this.stdDev(logReturns.slice(-72));
    const prevVol24h = this.stdDev(logReturns.slice(-48, -24));
    const volChangeRatio = safeDivide(realizedVol24h - prevVol24h, Math.max(1e-6, prevVol24h));

    let ewmaVar = 0.00004;
    for (let i = Math.max(0, logReturns.length - 120); i < logReturns.length; i++) {
      ewmaVar = this.ewmaLambda * ewmaVar + (1 - this.ewmaLambda) * logReturns[i] * logReturns[i];
    }
    const ewmaVol = Math.sqrt(Math.max(1e-12, ewmaVar));

    const rsi14 = this.computeRsi(closes, 14);
    const ema12Series = this.computeEmaSeries(closes, 12);
    const ema26Series = this.computeEmaSeries(closes, 26);
    const macdSeries = ema12Series.map((v, i) => v - ema26Series[i]);
    const signalSeries = this.computeEmaSeries(macdSeries, 9);
    const macdLineNorm = safeDivide(macdSeries[n - 1], cNow.close);
    const macdSignalNorm = safeDivide(signalSeries[n - 1], cNow.close);
    const macdHistNorm = macdLineNorm - macdSignalNorm;
    const roc12 = safeDivide(closes[n - 1] - closes[n - 13], closes[n - 13]);
    const prevRoc12 = safeDivide(closes[n - 2] - closes[n - 14], closes[n - 14]);
    const momentumDelta = roc12 - prevRoc12;

    const logVolume = Math.log1p(Math.max(0, cNow.volume));
    const avgVol24 = volumes.slice(-25, -1).reduce((a, b) => a + b, 0) / 24;
    const relativeVolume24h = safeDivide(cNow.volume, Math.max(1e-9, avgVol24), 1);
    const volumeChange1h = safeDivide(
      cNow.volume - symbolCandles[n - 2].volume,
      Math.max(1e-9, symbolCandles[n - 2].volume)
    );
    const obvSlope12h = this.computeObvSlope(symbolCandles.slice(-13));
    const takerBuyRatio =
      cNow.volume > 0 ? clip(safeDivide(cNow.takerBuyVolume, cNow.volume, 0.5), 0, 1) : 0.5;

    const prevCandle = symbolCandles[n - 2];
    const hasOi = marketType === 'FUTURES' && cNow.openInterest !== null && cNow.openInterest > 0;
    const hasPrevOi =
      hasOi && prevCandle.openInterest !== null && prevCandle.openInterest > 0;
    const hasFunding = marketType === 'FUTURES' && cNow.fundingRate !== null;
    const hasPrevFunding = hasFunding && prevCandle.fundingRate !== null;
    const hasLs = marketType === 'FUTURES' && cNow.longShortRatio !== null;
    const hasLiq = marketType === 'FUTURES' && cNow.liquidationData !== null;

    let btcRet1h: number | null = null;
    let btcRet6h: number | null = null;
    let btcVol24h: number | null = null;
    let btcTrend: number | null = null;
    let btcCorr24h: number | null = null;

    if (symbol === 'BTCUSDT') {
      btcRet1h = logReturn1h;
      btcRet6h = logReturn6h;
      btcVol24h = realizedVol24h;
      btcTrend = trendStrength;
      btcCorr24h = 1.0;
    } else if (causalBtc.length >= 55) {
      const bn = causalBtc.length;
      const bCloses = causalBtc.map((c) => c.close);
      btcRet1h = Math.log(bCloses[bn - 1] / bCloses[bn - 2]);
      btcRet6h = Math.log(bCloses[bn - 1] / bCloses[bn - 7]);
      const bRets: number[] = [];
      for (let i = Math.max(1, bn - 24); i < bn; i++) {
        bRets.push(Math.log(bCloses[i] / bCloses[i - 1]));
      }
      btcVol24h = this.stdDev(bRets);
      const bEma9 = this.computeEmaSeries(bCloses, 9)[bn - 1];
      const bEma50 = this.computeEmaSeries(bCloses, 50)[bn - 1];
      const bAtr = this.computeAtr(
        causalBtc.map((c) => c.high),
        causalBtc.map((c) => c.low),
        bCloses,
        14
      );
      btcTrend = safeDivide(bEma9 - bEma50, Math.max(1e-12, bAtr));
      btcCorr24h = this.pearsonCorr(logReturns.slice(-24), bRets.slice(-24));
    }

    const dt = new Date(targetTs);
    const utcHour = dt.getUTCHours();
    const dow = dt.getUTCDay();
    const session = getTradingSession(utcHour);

    const setFeature = (name: FeatureName, val: number | null, isAvail = val !== null) => {
      if (isAvail && val !== null && Number.isFinite(val)) {
        emptyRaw[name] = val;
        emptyAvail[name] = true;
      } else {
        emptyRaw[name] = null;
        emptyAvail[name] = false;
      }
    };

    setFeature('log_return_1h', logReturn1h);
    setFeature('log_return_3h', logReturn3h);
    setFeature('log_return_6h', logReturn6h);
    setFeature('log_return_12h', logReturn12h);
    setFeature('log_return_24h', logReturn24h);
    setFeature('pct_return_1h', pctReturn1h);
    setFeature('candle_body_ratio', candleBodyRatio);
    setFeature('upper_wick_ratio', upperWickRatio);
    setFeature('lower_wick_ratio', lowerWickRatio);
    setFeature('high_low_range_pct', highLowRangePct);
    setFeature('consecutive_candle_streak', streak);

    setFeature('ema9_dist', ema9Dist);
    setFeature('ema21_dist', ema21Dist);
    setFeature('ema50_dist', ema50Dist);
    setFeature('ema200_dist', ema200Dist);
    setFeature('ema9_slope', ema9Slope);
    setFeature('ema21_slope', ema21Slope);
    setFeature('ema50_slope', ema50Slope);
    setFeature('trend_strength', trendStrength);

    setFeature('rsi_14', (rsi14 - 50) / 50);
    setFeature('macd_line_norm', macdLineNorm);
    setFeature('macd_signal_norm', macdSignalNorm);
    setFeature('macd_hist_norm', macdHistNorm);
    setFeature('roc_12', roc12);
    setFeature('momentum_delta', momentumDelta);

    setFeature('atr_pct', atrPct);
    setFeature('realized_vol_24h', realizedVol24h);
    setFeature('realized_vol_72h', realizedVol72h);
    setFeature('ewma_volatility', ewmaVol);
    setFeature('vol_change_ratio', volChangeRatio);

    setFeature('log_volume', logVolume);
    setFeature('relative_volume_24h', relativeVolume24h);
    setFeature('volume_change_1h', volumeChange1h);
    setFeature('obv_slope_12h', obvSlope12h);
    setFeature('taker_buy_ratio', takerBuyRatio);

    setFeature('open_interest_log', hasOi ? Math.log1p(cNow.openInterest!) : null, hasOi);
    setFeature(
      'open_interest_change',
      hasPrevOi
        ? safeDivide(cNow.openInterest! - prevCandle.openInterest!, prevCandle.openInterest!)
        : null,
      hasPrevOi
    );
    setFeature('funding_rate', hasFunding ? cNow.fundingRate : null, hasFunding);
    setFeature(
      'funding_rate_change',
      hasPrevFunding ? cNow.fundingRate! - prevCandle.fundingRate! : null,
      hasPrevFunding
    );
    setFeature('long_short_ratio', hasLs ? cNow.longShortRatio : null, hasLs);
    setFeature(
      'taker_buy_sell_ratio_futures',
      marketType === 'FUTURES' && cNow.volume > 0
        ? safeDivide(cNow.takerBuyVolume, Math.max(1e-9, cNow.volume - cNow.takerBuyVolume), 1)
        : null,
      marketType === 'FUTURES' && cNow.volume > 0
    );
    setFeature(
      'liquidation_volume_log',
      hasLiq ? Math.log1p(Math.max(0, cNow.liquidationData!)) : null,
      hasLiq
    );

    setFeature('btc_return_1h', btcRet1h, btcRet1h !== null);
    setFeature('btc_return_6h', btcRet6h, btcRet6h !== null);
    setFeature('btc_volatility_24h', btcVol24h, btcVol24h !== null);
    setFeature('btc_trend_strength', btcTrend, btcTrend !== null);
    setFeature('btc_rolling_corr_24h', btcCorr24h, btcCorr24h !== null);

    setFeature('utc_hour_sin', Math.sin((2 * Math.PI * utcHour) / 24));
    setFeature('utc_hour_cos', Math.cos((2 * Math.PI * utcHour) / 24));
    setFeature('day_of_week_sin', Math.sin((2 * Math.PI * dow) / 7));
    setFeature('day_of_week_cos', Math.cos((2 * Math.PI * dow) / 7));
    setFeature('session_overlap_flag', session === 'LONDON_NY_OVERLAP' ? 1 : 0);

    const unavailableFeatures = FEATURE_NAMES.filter((f) => !emptyAvail[f]);
    const normalizedVector = normalizer.normalize(emptyRaw, emptyAvail);

    return {
      snapshotId: sha256(`${symbol}:${marketType}:${targetTs}:${FEATURE_SCHEMA_VERSION}`),
      timestampUtc: targetTs,
      symbol,
      marketType,
      featureVersion: FEATURE_SCHEMA_VERSION,
      rawValues: emptyRaw,
      normalizedVector,
      availability: emptyAvail,
      unavailableFeatures,
      ewmaVolatility: ewmaVol,
      isValidForPrediction: true,
      validationReason: null,
    };
  }

  private computeEmaSeries(values: number[], period: number): number[] {
    const k = 2 / (period + 1);
    const out = new Array<number>(values.length);
    out[0] = values[0];
    for (let i = 1; i < values.length; i++) {
      out[i] = values[i] * k + out[i - 1] * (1 - k);
    }
    return out;
  }

  private computeAtr(highs: number[], lows: number[], closes: number[], period: number): number {
    const trs: number[] = [];
    for (let i = 1; i < closes.length; i++) {
      const tr = Math.max(
        highs[i] - lows[i],
        Math.abs(highs[i] - closes[i - 1]),
        Math.abs(lows[i] - closes[i - 1])
      );
      trs.push(tr);
    }
    const slice = trs.slice(-period);
    if (slice.length === 0) return 0;
    return slice.reduce((a, b) => a + b, 0) / slice.length;
  }

  private computeRsi(closes: number[], period: number): number {
    if (closes.length < period + 1) return 50;
    let gains = 0;
    let losses = 0;
    for (let i = closes.length - period; i < closes.length; i++) {
      const diff = closes[i] - closes[i - 1];
      if (diff >= 0) gains += diff;
      else losses += -diff;
    }
    const avgGain = gains / period;
    const avgLoss = losses / period;
    if (avgLoss === 0) return 100;
    const rs = avgGain / avgLoss;
    return 100 - 100 / (1 + rs);
  }

  private computeObvSlope(candles: MarketCandle[]): number {
    if (candles.length < 3) return 0;
    let obv = 0;
    const obvSeries: number[] = [0];
    let avgVol = candles[0].volume;
    for (let i = 1; i < candles.length; i++) {
      avgVol += candles[i].volume;
      if (candles[i].close > candles[i - 1].close) obv += candles[i].volume;
      else if (candles[i].close < candles[i - 1].close) obv -= candles[i].volume;
      obvSeries.push(obv);
    }
    avgVol /= candles.length;
    return safeDivide(
      obvSeries[obvSeries.length - 1] - obvSeries[0],
      Math.max(1e-9, avgVol * candles.length)
    );
  }

  private stdDev(arr: number[]): number {
    if (arr.length < 2) return 0;
    const mean = arr.reduce((a, b) => a + b, 0) / arr.length;
    const variance =
      arr.reduce((acc, v) => acc + (v - mean) * (v - mean), 0) / (arr.length - 1);
    return Math.sqrt(Math.max(0, variance));
  }

  private pearsonCorr(a: number[], b: number[]): number {
    const len = Math.min(a.length, b.length);
    if (len < 5) return 0;
    const x = a.slice(-len);
    const y = b.slice(-len);
    const mx = x.reduce((s, v) => s + v, 0) / len;
    const my = y.reduce((s, v) => s + v, 0) / len;
    let num = 0;
    let dx2 = 0;
    let dy2 = 0;
    for (let i = 0; i < len; i++) {
      const dx = x[i] - mx;
      const dy = y[i] - my;
      num += dx * dy;
      dx2 += dx * dx;
      dy2 += dy * dy;
    }
    const denom = Math.sqrt(dx2 * dy2);
    return denom > 1e-12 ? clip(num / denom, -1, 1) : 0;
  }
}
