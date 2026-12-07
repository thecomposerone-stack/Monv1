import WebSocket from 'ws';
import type { MarketType } from '../../core/configuration/config.ts';
import { logger } from '../../core/logging/logger.ts';
import { floorToHourUtc } from '../../core/time/timeUtils.ts';
import type { ConnectionHealth, DataQualityFlag, MarketCandle } from '../../domain/market/types.ts';

export interface LiveTickerState {
  symbol: string;
  marketType: MarketType;
  lastPrice: number;
  bestBid: number | null;
  bestAsk: number | null;
  currentHourOpenTime: number;
  currentHourLiquidationUsd: number;
  updatedAtUtc: number;
}

export interface WsCallbacks {
  onClosedCandle: (candle: MarketCandle) => void;
  onLivePrice: (ticker: LiveTickerState) => void;
  onReconnectNeededRecovery: (marketType: MarketType) => void;
}

const MAX_RECONNECT_DELAY_MS = 60_000;
const LIFECYCLE_RECONNECT_MS = 23.5 * 3_600_000;
const HEARTBEAT_INTERVAL_MS = 30_000;
const WS_OPEN = 1;

export interface WsConnection {
  readyState: number;
  on(event: 'open' | 'close', listener: (...args: unknown[]) => void): this;
  on(event: 'message', listener: (raw: { toString(): string }) => void): this;
  on(event: 'error', listener: (err: Error) => void): this;
  ping(): void;
  terminate(): void;
  close(): void;
  removeAllListeners(): this;
}

export interface BinanceWsEndpoints {
  spot: string;
  futures: string;
}

const DEFAULT_WS_ENDPOINTS: BinanceWsEndpoints = {
  spot: 'wss://stream.binance.com:9443/stream?streams=',
  futures: 'wss://fstream.binance.com/market/stream?streams=',
};

export class BinanceWsManager {
  private spotWs: WsConnection | null = null;
  private futuresWs: WsConnection | null = null;
  private stopped = true;

  private spotReconnectAttempt = 0;
  private futuresReconnectAttempt = 0;
  private spotReconnectTimer: NodeJS.Timeout | null = null;
  private futuresReconnectTimer: NodeJS.Timeout | null = null;
  private spotLifecycleTimer: NodeJS.Timeout | null = null;
  private futuresLifecycleTimer: NodeJS.Timeout | null = null;
  private heartbeatTimer: NodeJS.Timeout | null = null;

  private readonly seenEvents = new Set<string>();
  private readonly lastEventTimeByStream = new Map<string, number>();
  private readonly liveState = new Map<string, LiveTickerState>();
  private readonly liquidationAccumByHour = new Map<string, number>();
  private readonly symbols: string[];
  private readonly callbacks: WsCallbacks;
  private readonly makeWebSocket: (url: string) => WsConnection;
  private readonly endpoints: BinanceWsEndpoints;

  public readonly health: Record<'SPOT_WS' | 'FUTURES_WS', ConnectionHealth> = {
    SPOT_WS: {
      channel: 'SPOT_WS',
      status: 'DISCONNECTED',
      lastMessageUtc: null,
      lastReconnectUtc: null,
      reconnectCount: 0,
      duplicateCount: 0,
      lastError: null,
      uptimeStartUtc: null,
    },
    FUTURES_WS: {
      channel: 'FUTURES_WS',
      status: 'DISCONNECTED',
      lastMessageUtc: null,
      lastReconnectUtc: null,
      reconnectCount: 0,
      duplicateCount: 0,
      lastError: null,
      uptimeStartUtc: null,
    },
  };

  constructor(
    symbols: string[],
    callbacks: WsCallbacks,
    makeWebSocket: (url: string) => WsConnection = (url) => new WebSocket(url) as unknown as WsConnection,
    endpoints: BinanceWsEndpoints = DEFAULT_WS_ENDPOINTS
  ) {
    this.symbols = symbols;
    this.callbacks = callbacks;
    this.makeWebSocket = makeWebSocket;
    this.endpoints = endpoints;
  }

  public start(): void {
    if (!this.stopped) return;
    this.stopped = false;
    this.connectChannel('SPOT');
    this.connectChannel('FUTURES');

    this.heartbeatTimer = setInterval(() => {
      const now = Date.now();
      for (const [key, ws, market] of [
        ['SPOT_WS', this.spotWs, 'SPOT'] as const,
        ['FUTURES_WS', this.futuresWs, 'FUTURES'] as const,
      ]) {
        if (ws && ws.readyState === WS_OPEN) {
          try {
            ws.ping();
          } catch {
            // Reconnect handler handles close
          }
          const lastMsg = this.health[key].lastMessageUtc;
          if (lastMsg && now - lastMsg > 90_000) {
            logger.warn('BinanceWs', `${key} stale (>90s silent), forcing reconnect`);
            ws.terminate();
            this.scheduleReconnect(market);
          }
        }
      }
    }, HEARTBEAT_INTERVAL_MS);
  }

  public stop(): void {
    this.stopped = true;
    if (this.heartbeatTimer) clearInterval(this.heartbeatTimer);
    if (this.spotReconnectTimer) clearTimeout(this.spotReconnectTimer);
    if (this.futuresReconnectTimer) clearTimeout(this.futuresReconnectTimer);
    if (this.spotLifecycleTimer) clearTimeout(this.spotLifecycleTimer);
    if (this.futuresLifecycleTimer) clearTimeout(this.futuresLifecycleTimer);

    if (this.spotWs) {
      this.spotWs.removeAllListeners();
      this.spotWs.close();
      this.spotWs = null;
    }
    if (this.futuresWs) {
      this.futuresWs.removeAllListeners();
      this.futuresWs.close();
      this.futuresWs = null;
    }
    this.health.SPOT_WS.status = 'DISCONNECTED';
    this.health.FUTURES_WS.status = 'DISCONNECTED';
  }

  public getLiveTicker(symbol: string, marketType: MarketType): LiveTickerState | null {
    return this.liveState.get(`${symbol}:${marketType}`) ?? null;
  }

  public getAllLiveTickers(): LiveTickerState[] {
    return Array.from(this.liveState.values());
  }

  private buildStreams(marketType: MarketType): string[] {
    const streams: string[] = [];
    for (const sym of this.symbols) {
      const lower = sym.toLowerCase();
      if (marketType === 'SPOT') {
        streams.push(`${lower}@kline_1h`, `${lower}@aggTrade`, `${lower}@bookTicker`);
      } else {
        streams.push(`${lower}@kline_1h`, `${lower}@aggTrade`, `${lower}@forceOrder`);
      }
    }
    return streams;
  }

  private connectChannel(marketType: MarketType): void {
    if (this.stopped) return;
    const channelKey = marketType === 'SPOT' ? 'SPOT_WS' : 'FUTURES_WS';
    const streams = this.buildStreams(marketType);
    const baseUrl = marketType === 'SPOT' ? this.endpoints.spot : this.endpoints.futures;
    const url = `${baseUrl}${streams.join('/')}`;

    this.health[channelKey].status = 'CONNECTING';
    const ws = this.makeWebSocket(url);

    if (marketType === 'SPOT') {
      this.spotWs = ws;
    } else {
      this.futuresWs = ws;
    }

    ws.on('open', () => {
      const wasReconnect = this.health[channelKey].reconnectCount > 0;
      this.health[channelKey].status = 'CONNECTED';
      this.health[channelKey].uptimeStartUtc = Date.now();
      this.health[channelKey].lastError = null;
      if (marketType === 'SPOT') this.spotReconnectAttempt = 0;
      else this.futuresReconnectAttempt = 0;

      logger.info('BinanceWs', `${channelKey} connected (${streams.length} streams)`);

      const lifecycleTimer = setTimeout(() => {
        logger.info('BinanceWs', `Performing 24h lifecycle rotation on ${channelKey}`);
        ws.close();
      }, LIFECYCLE_RECONNECT_MS);

      if (marketType === 'SPOT') {
        if (this.spotLifecycleTimer) clearTimeout(this.spotLifecycleTimer);
        this.spotLifecycleTimer = lifecycleTimer;
      } else {
        if (this.futuresLifecycleTimer) clearTimeout(this.futuresLifecycleTimer);
        this.futuresLifecycleTimer = lifecycleTimer;
      }

      if (wasReconnect) {
        this.callbacks.onReconnectNeededRecovery(marketType);
      }
    });

    ws.on('message', (raw: { toString(): string }) => {
      this.health[channelKey].lastMessageUtc = Date.now();
      try {
        const msg = JSON.parse(raw.toString()) as { stream?: string; data?: Record<string, unknown> };
        if (msg.stream && msg.data) {
          this.handleMessage(marketType, channelKey, msg.stream, msg.data);
        }
      } catch (err) {
        logger.warn('BinanceWs', `Malformed WS message on ${channelKey}`, {
          error: err instanceof Error ? err.message : String(err),
        });
      }
    });

    ws.on('error', (err) => {
      this.health[channelKey].status = 'ERROR';
      this.health[channelKey].lastError = err.message;
      logger.warn('BinanceWs', `${channelKey} error: ${err.message}`);
    });

    ws.on('close', (code) => {
      this.health[channelKey].status = 'DISCONNECTED';
      logger.warn('BinanceWs', `${channelKey} closed with code ${String(code)}`);
      if (!this.stopped) {
        this.scheduleReconnect(marketType);
      }
    });
  }

  private scheduleReconnect(marketType: MarketType): void {
    if (this.stopped) return;
    const channelKey = marketType === 'SPOT' ? 'SPOT_WS' : 'FUTURES_WS';
    const attempt =
      marketType === 'SPOT' ? this.spotReconnectAttempt++ : this.futuresReconnectAttempt++;
    const delayMs = Math.min(MAX_RECONNECT_DELAY_MS, 1000 * Math.pow(2, attempt));

    this.health[channelKey].reconnectCount += 1;
    this.health[channelKey].lastReconnectUtc = Date.now();

    const timer = setTimeout(() => this.connectChannel(marketType), delayMs);
    if (marketType === 'SPOT') {
      if (this.spotReconnectTimer) clearTimeout(this.spotReconnectTimer);
      this.spotReconnectTimer = timer;
    } else {
      if (this.futuresReconnectTimer) clearTimeout(this.futuresReconnectTimer);
      this.futuresReconnectTimer = timer;
    }
  }

  private handleMessage(
    marketType: MarketType,
    channelKey: 'SPOT_WS' | 'FUTURES_WS',
    stream: string,
    data: Record<string, unknown>
  ): void {
    const eventTime = Number(data.E ?? Date.now());
    const eventType = String(data.e ?? '');

    if (eventType === 'kline') {
      const k = data.k as Record<string, unknown>;
      const isClosed = Boolean(k.x);
      const openTime = Number(k.t);
      const symbol = String(k.s);
      const dedupKey = `${marketType}:${symbol}:kline:${openTime}:${isClosed ? 'C' : eventTime}`;

      if (isClosed) {
        if (this.seenEvents.has(dedupKey)) {
          this.health[channelKey].duplicateCount += 1;
          return;
        }
        this.recordSeenKey(dedupKey);
      }

      const closePrice = Number(k.c);
      this.updateLivePrice(symbol, marketType, closePrice, null, null, openTime);

      if (isClosed) {
        const liqKey = `${symbol}:${openTime}`;
        const liqUsd =
          marketType === 'FUTURES' ? this.liquidationAccumByHour.get(liqKey) ?? 0 : null;
        this.liquidationAccumByHour.delete(liqKey);

        const flags: DataQualityFlag[] = [marketType === 'SPOT' ? 'SPOT_OK' : 'FUTURES_OK'];
        if (marketType === 'FUTURES') {
          flags.push('OPEN_INTEREST_UNAVAILABLE', 'FUNDING_UNAVAILABLE', 'LS_RATIO_UNAVAILABLE');
        }

        const candle: MarketCandle = {
          timestampUtc: openTime,
          symbol,
          marketType,
          open: Number(k.o),
          high: Number(k.h),
          low: Number(k.l),
          close: closePrice,
          volume: Number(k.v),
          quoteVolume: Number(k.q),
          tradeCount: Number(k.n),
          takerBuyVolume: Number(k.V),
          takerBuyQuoteVolume: Number(k.Q),
          openInterest: null,
          fundingRate: null,
          longShortRatio: null,
          liquidationData: liqUsd,
          dataQualityFlags: flags,
        };
        this.callbacks.onClosedCandle(candle);
      }
      return;
    }

    if (eventType === 'aggTrade') {
      const aggId = Number(data.a);
      const symbol = String(data.s);
      const dedupKey = `${marketType}:${symbol}:agg:${aggId}`;
      if (this.seenEvents.has(dedupKey)) {
        this.health[channelKey].duplicateCount += 1;
        return;
      }
      this.recordSeenKey(dedupKey);

      const prevTime = this.lastEventTimeByStream.get(stream) ?? 0;
      if (eventTime < prevTime - 5000) {
        return;
      }
      this.lastEventTimeByStream.set(stream, eventTime);

      const price = Number(data.p);
      this.updateLivePrice(symbol, marketType, price, null, null, floorToHourUtc(eventTime));
      return;
    }

    if (stream.endsWith('@bookTicker') && data.s) {
      const symbol = String(data.s);
      const bid = Number(data.b);
      const ask = Number(data.a);
      const mid = (bid + ask) / 2;
      this.updateLivePrice(symbol, marketType, mid, bid, ask, floorToHourUtc(Date.now()));
      return;
    }

    if (eventType === 'forceOrder' && data.o) {
      const order = data.o as Record<string, unknown>;
      const symbol = String(order.s);
      const price = Number(order.p);
      const qty = Number(order.q);
      const hourTs = floorToHourUtc(Number(order.T ?? eventTime));
      const liqKey = `${symbol}:${hourTs}`;
      const usd = Number.isFinite(price * qty) ? price * qty : 0;
      this.liquidationAccumByHour.set(liqKey, (this.liquidationAccumByHour.get(liqKey) ?? 0) + usd);

      if (this.liquidationAccumByHour.size > 64) {
        const cutoff = hourTs - 3 * 3_600_000;
        for (const k of this.liquidationAccumByHour.keys()) {
          const tsPart = Number(k.split(':')[1]);
          if (Number.isFinite(tsPart) && tsPart < cutoff) {
            this.liquidationAccumByHour.delete(k);
          }
        }
      }
    }
  }

  private updateLivePrice(
    symbol: string,
    marketType: MarketType,
    lastPrice: number,
    bestBid: number | null,
    bestAsk: number | null,
    currentHourOpenTime: number
  ): void {
    if (!Number.isFinite(lastPrice) || lastPrice <= 0) return;
    const key = `${symbol}:${marketType}`;
    const existing = this.liveState.get(key);
    const liqUsd =
      marketType === 'FUTURES'
        ? this.liquidationAccumByHour.get(`${symbol}:${currentHourOpenTime}`) ?? 0
        : 0;

    const updated: LiveTickerState = {
      symbol,
      marketType,
      lastPrice,
      bestBid: bestBid ?? existing?.bestBid ?? null,
      bestAsk: bestAsk ?? existing?.bestAsk ?? null,
      currentHourOpenTime,
      currentHourLiquidationUsd: liqUsd,
      updatedAtUtc: Date.now(),
    };
    this.liveState.set(key, updated);
    this.callbacks.onLivePrice(updated);
  }

  private recordSeenKey(key: string): void {
    this.seenEvents.add(key);
    if (this.seenEvents.size > 5000) {
      const iter = this.seenEvents.values();
      for (let i = 0; i < 1000; i++) {
        const next = iter.next();
        if (next.done) break;
        this.seenEvents.delete(next.value);
      }
    }
  }
}
