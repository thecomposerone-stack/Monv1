import type { EngineConfig, MarketType } from '../../core/configuration/config.ts';
import { logger } from '../../core/logging/logger.ts';
import { floorToHourUtc, HOUR_MS } from '../../core/time/timeUtils.ts';
import type { DataQualityFlag, MarketCandle } from '../../domain/market/types.ts';
import { BinanceRestClient } from '../binance/binanceRestClient.ts';
import { MarketRepository } from '../repository/marketRepository.ts';
import { FileStorageManager } from '../synchronization/fileStorageManager.ts';

export interface SyncProgress {
  symbol: string;
  marketType: MarketType;
  downloadedCandles: number;
  targetHours: number;
  done: boolean;
  error: string | null;
}

export class HistoricalSyncService {
  private readonly activeSyncs = new Set<string>();
  private readonly config: EngineConfig;
  private readonly rest: BinanceRestClient;
  private readonly repo: MarketRepository;
  private readonly storage: FileStorageManager;

  constructor(
    config: EngineConfig,
    rest: BinanceRestClient,
    repo: MarketRepository,
    storage: FileStorageManager
  ) {
    this.config = config;
    this.rest = rest;
    this.repo = repo;
    this.storage = storage;
  }

  public isSyncing(symbol: string, marketType: MarketType): boolean {
    return this.activeSyncs.has(`${symbol}:${marketType}`);
  }

  public async syncHistorical(
    symbol: string,
    marketType: MarketType,
    targetHours = this.config.historicalTargetHours
  ): Promise<SyncProgress> {
    const key = `${symbol}:${marketType}`;
    if (this.activeSyncs.has(key)) {
      return {
        symbol,
        marketType,
        downloadedCandles: 0,
        targetHours,
        done: false,
        error: 'Sync already in progress',
      };
    }

    this.activeSyncs.add(key);
    const nowHour = floorToHourUtc(Date.now());
    const latestClosedOpenHour = nowHour - HOUR_MS;
    const desiredStartUtc = latestClosedOpenHour - (targetHours - 1) * HOUR_MS;

    let downloadedCandles = 0;

    try {
      const existingStats = this.repo.getCandleStats(symbol, marketType);
      this.repo.upsertSyncState({
        symbol,
        marketType,
        lastSyncedTimestampUtc: existingStats.latestUtc ?? 0,
        earliestTimestampUtc: existingStats.earliestUtc,
        totalCandles: existingStats.count,
        missingCount: existingStats.missingGaps,
        status: 'SYNCING',
        lastError: null,
        updatedAtUtc: Date.now(),
      });

      let cursorStart = desiredStartUtc;
      if (
        existingStats.earliestUtc !== null &&
        existingStats.earliestUtc <= desiredStartUtc + HOUR_MS &&
        existingStats.missingGaps === 0 &&
        existingStats.latestUtc !== null
      ) {
        cursorStart = existingStats.latestUtc + HOUR_MS;
      }

      while (cursorStart <= latestClosedOpenHour) {
        const batchEnd = Math.min(latestClosedOpenHour, cursorStart + 999 * HOUR_MS);
        const batch = await this.rest.fetchKlines({
          symbol,
          marketType,
          startTime: cursorStart,
          endTime: batchEnd + HOUR_MS - 1,
          limit: 1000,
          includeClosedOnly: true,
        });

        if (batch.length === 0) {
          cursorStart = batchEnd + HOUR_MS;
          continue;
        }

        if (marketType === 'FUTURES') {
          await this.enrichFuturesBatch(symbol, batch, cursorStart, batchEnd + HOUR_MS - 1);
        }

        this.repo.upsertCandlesBatch(batch);
        downloadedCandles += batch.length;

        const lastTs = batch[batch.length - 1].timestampUtc;
        cursorStart = lastTs + HOUR_MS;
      }

      const postStats = this.repo.getCandleStats(symbol, marketType);
      if (postStats.missingGaps > 0 && postStats.missingSamples.length > 0) {
        await this.recoverMissingRanges(symbol, marketType, postStats.missingSamples);
      }

      const finalStats = this.repo.getCandleStats(symbol, marketType);
      const syncState = {
        symbol,
        marketType,
        lastSyncedTimestampUtc: finalStats.latestUtc ?? 0,
        earliestTimestampUtc: finalStats.earliestUtc,
        totalCandles: finalStats.count,
        missingCount: finalStats.missingGaps,
        status: 'READY' as const,
        lastError: null,
        updatedAtUtc: Date.now(),
      };
      this.repo.upsertSyncState(syncState);
      this.storage.saveCheckpoint('synchronization.json', {
        updatedAtUtc: Date.now(),
        states: this.repo.getAllSyncStates(),
      });

      logger.info(
        'HistoricalSync',
        `Synchronized ${symbol} ${marketType}: +${downloadedCandles} candles (total=${finalStats.count}, gaps=${finalStats.missingGaps})`
      );

      return {
        symbol,
        marketType,
        downloadedCandles,
        targetHours,
        done: true,
        error: null,
      };
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error('HistoricalSync', `Failed syncing ${symbol} ${marketType}: ${msg}`);
      const stats = this.repo.getCandleStats(symbol, marketType);
      this.repo.upsertSyncState({
        symbol,
        marketType,
        lastSyncedTimestampUtc: stats.latestUtc ?? 0,
        earliestTimestampUtc: stats.earliestUtc,
        totalCandles: stats.count,
        missingCount: stats.missingGaps,
        status: 'ERROR',
        lastError: msg,
        updatedAtUtc: Date.now(),
      });
      return {
        symbol,
        marketType,
        downloadedCandles,
        targetHours,
        done: false,
        error: msg,
      };
    } finally {
      this.activeSyncs.delete(key);
    }
  }

  public async catchUpRecent(symbol: string, marketType: MarketType, hours = 48): Promise<number> {
    const nowHour = floorToHourUtc(Date.now());
    const startTime = nowHour - hours * HOUR_MS;
    const candles = await this.rest.fetchKlines({
      symbol,
      marketType,
      startTime,
      limit: Math.min(1000, hours + 2),
      includeClosedOnly: true,
    });
    if (candles.length === 0) return 0;
    if (marketType === 'FUTURES') {
      await this.enrichFuturesBatch(symbol, candles, startTime, nowHour);
    }
    this.repo.upsertCandlesBatch(candles);
    const stats = this.repo.getCandleStats(symbol, marketType);
    this.repo.upsertSyncState({
      symbol,
      marketType,
      lastSyncedTimestampUtc: stats.latestUtc ?? 0,
      earliestTimestampUtc: stats.earliestUtc,
      totalCandles: stats.count,
      missingCount: stats.missingGaps,
      status: 'READY',
      lastError: null,
      updatedAtUtc: Date.now(),
    });
    return candles.length;
  }

  private async enrichFuturesBatch(
    symbol: string,
    batch: MarketCandle[],
    startTime: number,
    endTime: number
  ): Promise<void> {
    const { fundingByHour, openInterestByHour, longShortByHour } =
      await this.rest.fetchFuturesMetricsMap({
        symbol,
        startTime,
        endTime,
        limit: 1000,
      });

    let lastFunding: number | null = null;
    for (const c of batch) {
      if (fundingByHour.has(c.timestampUtc)) {
        lastFunding = fundingByHour.get(c.timestampUtc)!;
      }
      c.fundingRate = fundingByHour.get(c.timestampUtc) ?? lastFunding;
      c.openInterest = openInterestByHour.get(c.timestampUtc) ?? null;
      c.longShortRatio = longShortByHour.get(c.timestampUtc) ?? null;

      const flags: DataQualityFlag[] = ['FUTURES_OK'];
      if (c.openInterest === null) flags.push('OPEN_INTEREST_UNAVAILABLE');
      if (c.fundingRate === null) flags.push('FUNDING_UNAVAILABLE');
      if (c.longShortRatio === null) flags.push('LS_RATIO_UNAVAILABLE');
      if (c.liquidationData === null) flags.push('LIQUIDATION_UNAVAILABLE');
      c.dataQualityFlags = flags;
    }
  }

  private async recoverMissingRanges(
    symbol: string,
    marketType: MarketType,
    missingTimestamps: number[]
  ): Promise<void> {
    if (missingTimestamps.length === 0) return;
    const sorted = [...missingTimestamps].sort((a, b) => a - b);
    let cursor = sorted[0];
    const maxTs = sorted[sorted.length - 1];

    while (cursor <= maxTs) {
      const windowEnd = Math.min(maxTs, cursor + 999 * HOUR_MS);
      const recovered = await this.rest.fetchKlines({
        symbol,
        marketType,
        startTime: cursor,
        endTime: windowEnd + HOUR_MS - 1,
        limit: 1000,
        includeClosedOnly: true,
      });
      if (recovered.length > 0) {
        if (marketType === 'FUTURES') {
          await this.enrichFuturesBatch(symbol, recovered, cursor, windowEnd + HOUR_MS - 1);
        }
        this.repo.upsertCandlesBatch(recovered);
        cursor = recovered[recovered.length - 1].timestampUtc + HOUR_MS;
      } else {
        cursor = windowEnd + HOUR_MS;
      }
    }
  }
}
