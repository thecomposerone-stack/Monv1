import type { MarketType } from '../../core/configuration/config.ts';
import { logger } from '../../core/logging/logger.ts';
import { isExactHourBoundary } from '../../core/time/timeUtils.ts';
import type { DataQualityFlag, MarketCandle, MarketSnapshot } from '../../domain/market/types.ts';

const SPOT_BASE = 'https://api.binance.com';
const FUTURES_BASE = 'https://fapi.binance.com';

export interface BinanceRestEndpoints {
  spot: string;
  futures: string;
}

const DEFAULT_REST_ENDPOINTS: BinanceRestEndpoints = { spot: SPOT_BASE, futures: FUTURES_BASE };

interface RawKlineRow extends Array<string | number> {
  0: number;
  1: string;
  2: string;
  3: string;
  4: string;
  5: string;
  6: number;
  7: string;
  8: number;
  9: string;
  10: string;
}

export class BinanceRestClient {
  private lastRequestMs = 0;
  private readonly minDelayMs = 80;
  private readonly endpoints: BinanceRestEndpoints;

  constructor(endpoints: BinanceRestEndpoints = DEFAULT_REST_ENDPOINTS) {
    this.endpoints = endpoints;
  }

  private async throttledFetchJson<T>(url: string, retries = 3): Promise<T> {
    for (let attempt = 0; attempt <= retries; attempt++) {
      const elapsed = Date.now() - this.lastRequestMs;
      if (elapsed < this.minDelayMs) {
        await new Promise((r) => setTimeout(r, this.minDelayMs - elapsed));
      }
      this.lastRequestMs = Date.now();

      try {
        const res = await fetch(url, {
          headers: { Accept: 'application/json' },
          signal: AbortSignal.timeout(15_000),
        });

        if (res.status === 429 || res.status === 418 || res.status >= 500) {
          const retryAfter = Number(res.headers.get('Retry-After') ?? '0');
          const waitMs = Math.max(retryAfter * 1000, Math.min(30_000, 1000 * Math.pow(2, attempt)));
          logger.warn('BinanceRest', `Rate limit/server status ${res.status} on ${url}, retrying in ${waitMs}ms`);
          await new Promise((r) => setTimeout(r, waitMs));
          continue;
        }

        if (!res.ok) {
          const body = await res.text();
          throw new Error(`HTTP ${res.status} from ${url}: ${body.slice(0, 200)}`);
        }

        return (await res.json()) as T;
      } catch (err) {
        if (attempt === retries) throw err;
        const waitMs = 1000 * Math.pow(2, attempt);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
    throw new Error(`Exhausted retries for ${url}`);
  }

  public async ping(marketType: MarketType): Promise<boolean> {
    const base = marketType === 'SPOT' ? this.endpoints.spot : this.endpoints.futures;
    const url = marketType === 'SPOT' ? `${base}/api/v3/ping` : `${base}/fapi/v1/ping`;
    await this.throttledFetchJson<Record<string, never>>(url, 1);
    return true;
  }

  public async fetchKlines(params: {
    symbol: string;
    marketType: MarketType;
    startTime?: number;
    endTime?: number;
    limit?: number;
    includeClosedOnly?: boolean;
  }): Promise<MarketCandle[]> {
    const base = params.marketType === 'SPOT' ? this.endpoints.spot : this.endpoints.futures;
    const endpoint = params.marketType === 'SPOT' ? '/api/v3/klines' : '/fapi/v1/klines';
    const qs = new URLSearchParams({
      symbol: params.symbol,
      interval: '1h',
      limit: String(Math.min(1000, params.limit ?? 1000)),
    });
    if (params.startTime !== undefined) qs.set('startTime', String(params.startTime));
    if (params.endTime !== undefined) qs.set('endTime', String(params.endTime));

    const rows = await this.throttledFetchJson<RawKlineRow[]>(`${base}${endpoint}?${qs.toString()}`);
    const now = Date.now();
    const candles: MarketCandle[] = [];

    for (const row of rows) {
      const openTime = Number(row[0]);
      const closeTime = Number(row[6]);
      if (params.includeClosedOnly !== false && closeTime >= now) {
        continue;
      }
      const open = Number(row[1]);
      const high = Number(row[2]);
      const low = Number(row[3]);
      const close = Number(row[4]);
      const volume = Number(row[5]);
      const quoteVolume = Number(row[7]);
      const tradeCount = Number(row[8]);
      const takerBuyVolume = Number(row[9]);
      const takerBuyQuoteVolume = Number(row[10]);

      const flags: DataQualityFlag[] = [
        params.marketType === 'SPOT' ? 'SPOT_OK' : 'FUTURES_OK',
      ];
      const ohlcValid =
        isExactHourBoundary(openTime) &&
        Number.isFinite(open) &&
        Number.isFinite(high) &&
        Number.isFinite(low) &&
        Number.isFinite(close) &&
        open > 0 &&
        low > 0 &&
        high >= Math.max(open, close) &&
        low <= Math.min(open, close);

      if (!ohlcValid) {
        flags.push('OHLC_INVALID');
      }
      if (params.marketType === 'FUTURES') {
        flags.push(
          'OPEN_INTEREST_UNAVAILABLE',
          'FUNDING_UNAVAILABLE',
          'LS_RATIO_UNAVAILABLE',
          'LIQUIDATION_UNAVAILABLE'
        );
      }

      candles.push({
        timestampUtc: openTime,
        symbol: params.symbol,
        marketType: params.marketType,
        open,
        high,
        low,
        close,
        volume,
        quoteVolume,
        tradeCount,
        takerBuyVolume,
        takerBuyQuoteVolume,
        openInterest: null,
        fundingRate: null,
        longShortRatio: null,
        liquidationData: null,
        dataQualityFlags: flags,
      });
    }

    return candles;
  }

  public async fetchFuturesMetricsMap(params: {
    symbol: string;
    startTime?: number;
    endTime?: number;
    limit?: number;
  }): Promise<{
    fundingByHour: Map<number, number>;
    openInterestByHour: Map<number, number>;
    longShortByHour: Map<number, number>;
  }> {
    const fundingByHour = new Map<number, number>();
    const openInterestByHour = new Map<number, number>();
    const longShortByHour = new Map<number, number>();

    try {
      const fQs = new URLSearchParams({
        symbol: params.symbol,
        limit: String(Math.min(1000, params.limit ?? 1000)),
      });
      if (params.startTime !== undefined) fQs.set('startTime', String(params.startTime));
      if (params.endTime !== undefined) fQs.set('endTime', String(params.endTime));
      const fRows = await this.throttledFetchJson<
        Array<{ fundingTime: number; fundingRate: string }>
      >(`${this.endpoints.futures}/fapi/v1/fundingRate?${fQs.toString()}`, 1);
      for (const r of fRows) {
        const hourTs = Math.floor(Number(r.fundingTime) / 3_600_000) * 3_600_000;
        const val = Number(r.fundingRate);
        if (Number.isFinite(val)) fundingByHour.set(hourTs, val);
      }
    } catch (err) {
      logger.warn('BinanceRest', `Funding rate history unavailable for ${params.symbol}`, {
        error: err instanceof Error ? err.message : String(err),
      });
    }

    const thirtyDaysAgo = Date.now() - 29 * 24 * 3_600_000;
    const effectiveStart = params.startTime ? Math.max(params.startTime, thirtyDaysAgo) : thirtyDaysAgo;
    const effectiveEnd = params.endTime ?? Date.now();
    if (effectiveEnd >= effectiveStart && effectiveEnd >= thirtyDaysAgo) {
      const STEP_MS = 500 * 3_600_000;
      for (let chunkStart = effectiveStart; chunkStart <= effectiveEnd; chunkStart += STEP_MS) {
        const chunkEnd = Math.min(effectiveEnd, chunkStart + 499 * 3_600_000);
        try {
          const oiQs = new URLSearchParams({
            symbol: params.symbol,
            period: '1h',
            limit: '500',
            startTime: String(chunkStart),
            endTime: String(chunkEnd),
          });
          const oiRows = await this.throttledFetchJson<
            Array<{ timestamp: number; sumOpenInterest: string }>
          >(`${this.endpoints.futures}/futures/data/openInterestHist?${oiQs.toString()}`, 1);
          for (const r of oiRows) {
            const hourTs = Math.floor(Number(r.timestamp) / 3_600_000) * 3_600_000;
            const val = Number(r.sumOpenInterest);
            if (Number.isFinite(val)) openInterestByHour.set(hourTs, val);
          }
        } catch {
          // Marked unavailable
        }

        try {
          const lsQs = new URLSearchParams({
            symbol: params.symbol,
            period: '1h',
            limit: '500',
            startTime: String(chunkStart),
            endTime: String(chunkEnd),
          });
          const lsRows = await this.throttledFetchJson<
            Array<{ timestamp: number; longShortRatio: string }>
          >(`${this.endpoints.futures}/futures/data/globalLongShortAccountRatio?${lsQs.toString()}`, 1);
          for (const r of lsRows) {
            const hourTs = Math.floor(Number(r.timestamp) / 3_600_000) * 3_600_000;
            const val = Number(r.longShortRatio);
            if (Number.isFinite(val)) longShortByHour.set(hourTs, val);
          }
        } catch {
          // Marked unavailable
        }
      }
    }

    return { fundingByHour, openInterestByHour, longShortByHour };
  }

  public async fetchMarketSnapshot(symbol: string, marketType: MarketType): Promise<MarketSnapshot> {
    const base = marketType === 'SPOT' ? this.endpoints.spot : this.endpoints.futures;
    const tickerPath = marketType === 'SPOT' ? '/api/v3/ticker/24hr' : '/fapi/v1/ticker/24hr';
    const ticker = await this.throttledFetchJson<{
      lastPrice: string;
      bidPrice?: string;
      askPrice?: string;
      volume: string;
    }>(`${base}${tickerPath}?symbol=${encodeURIComponent(symbol)}`, 1);

    let openInterest: number | null = null;
    let fundingRate: number | null = null;
    if (marketType === 'FUTURES') {
      try {
        const oi = await this.throttledFetchJson<{ openInterest: string }>(
          `${this.endpoints.futures}/fapi/v1/openInterest?symbol=${encodeURIComponent(symbol)}`,
          1
        );
        openInterest = Number(oi.openInterest);
      } catch {
        openInterest = null;
      }
      try {
        const prem = await this.throttledFetchJson<{ lastFundingRate: string }>(
          `${this.endpoints.futures}/fapi/v1/premiumIndex?symbol=${encodeURIComponent(symbol)}`,
          1
        );
        fundingRate = Number(prem.lastFundingRate);
      } catch {
        fundingRate = null;
      }
    }

    return {
      symbol,
      marketType,
      lastPrice: Number(ticker.lastPrice),
      bidPrice: ticker.bidPrice ? Number(ticker.bidPrice) : null,
      askPrice: ticker.askPrice ? Number(ticker.askPrice) : null,
      volume24h: Number(ticker.volume),
      openInterest,
      fundingRate,
      timestampUtc: Date.now(),
    };
  }
}
