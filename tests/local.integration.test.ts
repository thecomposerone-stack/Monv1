import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { after, before, test } from 'node:test';
import { createDefaultConfig } from '../src/core/configuration/config.ts';
import { HOUR_MS } from '../src/core/time/timeUtils.ts';
import { buildProjectZipBuffer } from '../src/core/utilities/zipArchive.ts';
import { BinanceRestClient } from '../src/data/binance/binanceRestClient.ts';
import {
  type BinanceWsEndpoints,
  BinanceWsManager,
  type WsConnection,
} from '../src/data/binance/binanceWsManager.ts';
import { SqliteDatabase } from '../src/data/database/sqliteDb.ts';
import { MarketRepository } from '../src/data/repository/marketRepository.ts';
import { FileStorageManager } from '../src/data/synchronization/fileStorageManager.ts';
import { FeatureEngineer } from '../src/domain/features/featureEngineer.ts';
import { OnlineLearningEngine } from '../src/domain/learning/onlineLearningEngine.ts';
import type { MarketCandle } from '../src/domain/market/types.ts';
import { OutcomeMonitor } from '../src/domain/prediction/outcomeMonitor.ts';
import { UserDecisionService } from '../src/domain/risk/userDecisionService.ts';

const GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
let server: http.Server;
let baseUrl = '';
let port = 0;
const upgradedPaths: string[] = [];
const openSockets = new Set<{ destroy(): void }>();

function frame(opcode: number, payload: Buffer): Buffer {
  if (payload.length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, payload.length]), payload]);
  if (payload.length <= 0xffff) {
    const header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 126;
    header.writeUInt16BE(payload.length, 2);
    return Buffer.concat([header, payload]);
  }
  throw new Error('Local test frame too large');
}

function candleRow(openTime: number, i: number): unknown[] {
  const close = 60000 + i * 2 + Math.sin(i / 7) * 90;
  const open = close - Math.cos(i / 5) * 12;
  return [
    openTime,
    open.toFixed(4),
    (Math.max(open, close) + 20).toFixed(4),
    (Math.min(open, close) - 20).toFixed(4),
    close.toFixed(4),
    '12.5',
    openTime + HOUR_MS - 1,
    '750000.0',
    180,
    '6.2',
    '372000.0',
  ];
}

function wsEvents(isFutures: boolean): Array<{ stream: string; data: Record<string, unknown> }> {
  const now = Date.now();
  const openTime = Math.floor(now / HOUR_MS) * HOUR_MS;
  const common = { s: 'BTCUSDT', E: now };
  const kline = {
    ...common,
    e: 'kline',
    k: {
      t: openTime,
      s: 'BTCUSDT',
      x: true,
      o: '60000',
      h: '60120',
      l: '59900',
      c: '60080',
      v: '12.5',
      q: '750000',
      n: 180,
      V: '6.2',
      Q: '372000',
    },
  };
  const events: Array<{ stream: string; data: Record<string, unknown> }> = [
    { stream: 'btcusdt@aggTrade', data: { ...common, e: 'aggTrade', a: isFutures ? 2002 : 1001, p: '60080', q: '0.02' } },
  ];
  if (isFutures) {
    events.push({
      stream: 'btcusdt@forceOrder',
      data: { ...common, e: 'forceOrder', o: { s: 'BTCUSDT', S: 'SELL', p: '60000', q: '0.01', T: now } },
    });
  } else {
    events.push({
      stream: 'btcusdt@bookTicker',
      data: { ...common, u: 1, b: '60079', B: '1', a: '60081', A: '1' },
    });
  }
  events.push({ stream: 'btcusdt@kline_1h', data: kline });
  events.push({ stream: 'btcusdt@kline_1h', data: kline });
  return events;
}

function createLocalServer(): Promise<void> {
  server = http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', baseUrl || 'http://127.0.0.1');
    if (url.pathname.endsWith('/ping')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{}');
      return;
    }
    if (url.pathname.endsWith('/klines')) {
      const limit = Math.min(1000, Number(url.searchParams.get('limit') ?? 500));
      const lastClosedOpen = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - HOUR_MS;
      const first = lastClosedOpen - (limit - 1) * HOUR_MS;
      const rows = Array.from({ length: limit }, (_, i) => candleRow(first + i * HOUR_MS, i));
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify(rows));
      return;
    }
    if (url.pathname.endsWith('/fundingRate')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ fundingTime: Math.floor(Date.now() / HOUR_MS) * HOUR_MS, fundingRate: '0.0001' }]));
      return;
    }
    if (url.pathname.endsWith('/openInterestHist')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ timestamp: Math.floor(Date.now() / HOUR_MS) * HOUR_MS, sumOpenInterest: '1234.5' }]));
      return;
    }
    if (url.pathname.endsWith('/globalLongShortAccountRatio')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify([{ timestamp: Math.floor(Date.now() / HOUR_MS) * HOUR_MS, longShortRatio: '1.2' }]));
      return;
    }
    if (url.pathname.endsWith('/ticker/24hr')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ lastPrice: '60000', bidPrice: '59999', askPrice: '60001', volume: '1000' }));
      return;
    }
    if (url.pathname.endsWith('/openInterest')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ openInterest: '1234.5' }));
      return;
    }
    if (url.pathname.endsWith('/premiumIndex')) {
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ lastFundingRate: '0.0001' }));
      return;
    }
    res.writeHead(404);
    res.end('{}');
  });
  server.on('upgrade', (req, socket) => {
    const key = req.headers['sec-websocket-key'];
    if (!key) {
      socket.destroy();
      return;
    }
    const accept = createHash('sha1').update(`${key}${GUID}`).digest('base64');
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
        `Sec-WebSocket-Accept: ${accept}\r\n\r\n`
    );
    upgradedPaths.push(req.url ?? '');
    openSockets.add(socket);
    socket.on('close', () => openSockets.delete(socket));
    const isFutures = (req.url ?? '').startsWith('/futures/market/stream');
    setTimeout(() => {
      for (const event of wsEvents(isFutures)) {
        if (!socket.destroyed) socket.write(frame(1, Buffer.from(JSON.stringify(event))));
      }
    }, 25);
    socket.on('data', (chunk: Buffer) => {
      if (chunk.length >= 2) {
        const opcode = chunk[0] & 0x0f;
        if (opcode === 9) socket.write(frame(10, Buffer.alloc(0)));
        if (opcode === 8) socket.end(frame(8, Buffer.alloc(0)));
      }
    });
  });
  return new Promise((resolve) =>
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address() as net.AddressInfo;
      port = addr.port;
      baseUrl = `http://127.0.0.1:${port}`;
      resolve();
    })
  );
}

class LocalWsClient extends EventEmitter implements WsConnection {
  readyState = 0;
  private socket: net.Socket;
  private buffer = Buffer.alloc(0);
  private handshaken = false;
  constructor(url: string) {
    super();
    const parsed = new URL(url);
    this.socket = net.createConnection({ host: parsed.hostname, port: Number(parsed.port) }, () => {
      const key = randomBytes(16).toString('base64');
      this.socket.write(
        `GET ${parsed.pathname}${parsed.search} HTTP/1.1\r\nHost: ${parsed.host}\r\n` +
          'Upgrade: websocket\r\nConnection: Upgrade\r\n' +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`
      );
    });
    this.socket.on('data', (chunk) => this.consume(chunk));
    this.socket.on('error', (err) => {
      if (this.listenerCount('error') > 0) this.emit('error', err);
    });
    this.socket.on('close', () => {
      this.readyState = 3;
      this.emit('close', 1000);
    });
  }
  private consume(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk]);
    if (!this.handshaken) {
      const end = this.buffer.indexOf('\r\n\r\n');
      if (end < 0) return;
      const header = this.buffer.subarray(0, end).toString();
      if (!header.startsWith('HTTP/1.1 101')) {
        this.emit('error', new Error(`Local WS handshake failed: ${header}`));
        this.socket.destroy();
        return;
      }
      this.buffer = this.buffer.subarray(end + 4);
      this.handshaken = true;
      this.readyState = 1;
      this.emit('open');
    }
    while (this.buffer.length >= 2) {
      const opcode = this.buffer[0] & 0x0f;
      let len = this.buffer[1] & 0x7f;
      let offset = 2;
      if (len === 126) {
        if (this.buffer.length < 4) return;
        len = this.buffer.readUInt16BE(2);
        offset = 4;
      }
      if (this.buffer.length < offset + len) return;
      const payload = this.buffer.subarray(offset, offset + len);
      this.buffer = this.buffer.subarray(offset + len);
      if (opcode === 1) this.emit('message', payload);
      else if (opcode === 9) this.sendFrame(10, payload);
      else if (opcode === 8) {
        this.readyState = 3;
        this.socket.end();
      }
    }
  }
  private sendFrame(opcode: number, payload: Buffer): void {
    const mask = randomBytes(4);
    const masked = Buffer.from(payload);
    for (let i = 0; i < masked.length; i++) masked[i] ^= mask[i % 4];
    const header =
      payload.length < 126
        ? Buffer.from([0x80 | opcode, 0x80 | payload.length])
        : Buffer.from([0x80 | opcode, 0x80 | 126, payload.length >> 8, payload.length & 255]);
    this.socket.write(Buffer.concat([header, mask, masked]));
  }
  ping(): void {
    if (this.readyState === 1) this.sendFrame(9, Buffer.alloc(0));
  }
  terminate(): void {
    this.readyState = 3;
    this.socket.destroy();
  }
  close(): void {
    if (this.readyState < 2) {
      this.readyState = 2;
      this.sendFrame(8, Buffer.alloc(0));
      this.socket.end();
    }
  }
}

let tmpDir = '';
before(async () => {
  await createLocalServer();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-local-e2e-'));
});
after(async () => {
  for (const socket of openSockets) socket.destroy();
  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (tmpDir && fs.existsSync(tmpDir)) fs.rmSync(tmpDir, { recursive: true, force: true });
});

test('Local Binance-compatible REST: Spot/Futures ping and closed hourly candles', async () => {
  const rest = new BinanceRestClient({ spot: baseUrl, futures: baseUrl });
  assert.equal(await rest.ping('SPOT'), true);
  assert.equal(await rest.ping('FUTURES'), true);
  const spot = await rest.fetchKlines({ symbol: 'BTCUSDT', marketType: 'SPOT', limit: 320, includeClosedOnly: true });
  const futures = await rest.fetchKlines({ symbol: 'BTCUSDT', marketType: 'FUTURES', limit: 320, includeClosedOnly: true });
  assert.equal(spot.length, 320);
  assert.equal(futures.length, 320);
  assert.ok(spot.every((c) => c.dataQualityFlags.includes('SPOT_OK')));
  assert.ok(futures.every((c) => c.dataQualityFlags.includes('FUTURES_OK')));
  for (let i = 1; i < spot.length; i++) assert.equal(spot[i].timestampUtc - spot[i - 1].timestampUtc, HOUR_MS);
  const metrics = await rest.fetchFuturesMetricsMap({ symbol: 'BTCUSDT', startTime: Date.now() - 2 * HOUR_MS, limit: 10 });
  assert.ok(metrics.fundingByHour.size > 0);
  assert.ok(metrics.openInterestByHour.size > 0);
  assert.ok(metrics.longShortByHour.size > 0);
  const spotTicker = await rest.fetchMarketSnapshot('BTCUSDT', 'SPOT');
  const futuresTicker = await rest.fetchMarketSnapshot('BTCUSDT', 'FUTURES');
  assert.equal(spotTicker.lastPrice, 60000);
  assert.equal(futuresTicker.openInterest, 1234.5);
  assert.equal(futuresTicker.fundingRate, 0.0001);
});

test('Local RFC6455 WebSocket: Spot + routed USD-M Futures, events, candle delivery and clean stop', async () => {
  const events: string[] = [];
  const closed: string[] = [];
  const endpoints: BinanceWsEndpoints = {
    spot: `ws://127.0.0.1:${port}/spot/stream?streams=`,
    futures: `ws://127.0.0.1:${port}/futures/market/stream?streams=`,
  };
  const manager = new BinanceWsManager(
    ['BTCUSDT'],
    {
      onClosedCandle: (c) => closed.push(c.marketType),
      onLivePrice: (t) => events.push(`${t.marketType}:${t.lastPrice}`),
      onReconnectNeededRecovery: () => {},
    },
    (url) => new LocalWsClient(url),
    endpoints
  );
  manager.start();
  const deadline = Date.now() + 3000;
  while (Date.now() < deadline && (closed.length < 2 || events.length < 4)) {
    await new Promise((r) => setTimeout(r, 20));
  }
  assert.equal(manager.health.SPOT_WS.status, 'CONNECTED');
  assert.equal(manager.health.FUTURES_WS.status, 'CONNECTED');
  assert.ok(closed.includes('SPOT') && closed.includes('FUTURES'));
  assert.ok(manager.getLiveTicker('BTCUSDT', 'SPOT')?.bestBid);
  assert.ok(manager.getLiveTicker('BTCUSDT', 'FUTURES'));
  assert.equal(manager.getLiveTicker('BTCUSDT', 'FUTURES')?.currentHourLiquidationUsd, 600);
  assert.ok(manager.health.SPOT_WS.duplicateCount >= 1);
  assert.ok(manager.health.FUTURES_WS.duplicateCount >= 1);
  assert.ok(upgradedPaths.some((p) => p.startsWith('/futures/market/stream?streams=')));
  assert.ok(upgradedPaths.some((p) => p.startsWith('/spot/stream?streams=')));
  manager.stop();
  assert.equal(manager.health.SPOT_WS.status, 'DISCONNECTED');
  assert.equal(manager.health.FUTURES_WS.status, 'DISCONNECTED');
});

function syntheticCandles(symbol: string, marketType: 'SPOT' | 'FUTURES', count: number): MarketCandle[] {
  const baseTs = Math.floor(Date.now() / HOUR_MS) * HOUR_MS - count * HOUR_MS;
  let previous = 60000;
  return Array.from({ length: count }, (_, i) => {
    const change =
      0.0008 * Math.sin(i / 4) + 0.00035 * Math.cos(i / 11) + ((i % 13) - 6) * 0.000025;
    const close = previous * (1 + change);
    const open = previous;
    const high = Math.max(open, close) * 1.0015;
    const low = Math.min(open, close) * 0.9985;
    const candle: MarketCandle = {
      timestampUtc: baseTs + i * HOUR_MS,
      symbol,
      marketType,
      open,
      high,
      low,
      close,
      volume: 10 + (i % 17),
      quoteVolume: close * (10 + (i % 17)),
      tradeCount: 100 + (i % 31),
      takerBuyVolume: (10 + (i % 17)) * (0.45 + (i % 7) * 0.01),
      takerBuyQuoteVolume: close * (10 + (i % 17)) * 0.5,
      openInterest: marketType === 'FUTURES' ? 100000 + i * 10 : null,
      fundingRate: marketType === 'FUTURES' ? 0.0001 * Math.sin(i / 20) : null,
      longShortRatio: marketType === 'FUTURES' ? 1 + 0.1 * Math.sin(i / 13) : null,
      liquidationData: marketType === 'FUTURES' ? 1000 + i : null,
      dataQualityFlags: [marketType === 'SPOT' ? 'SPOT_OK' : 'FUTURES_OK'],
    };
    previous = close;
    return candle;
  });
}

test('Local SQLite prediction lifecycle & HOLD decision evaluation correctness', () => {
  const cfg = createDefaultConfig(path.join(tmpDir, 'prediction-db'));
  const db = new SqliteDatabase(cfg.paths.dbPath);
  const repo = new MarketRepository(db);
  const storage = new FileStorageManager(cfg);
  const candles = syntheticCandles('BTCUSDT', 'SPOT', 340);
  repo.upsertCandlesBatch(candles);
  const engineer = new FeatureEngineer(cfg.ewma.lambda);
  const learning = new OnlineLearningEngine(cfg, repo, storage);
  const decisions = new UserDecisionService(cfg, repo);
  const outcomes = new OutcomeMonitor(cfg, repo, learning, decisions);
  const pair = learning.getOrLoadPairModels('BTCUSDT', 'SPOT');
  let generated = 0;

  for (let i = 210; i < 275; i++) {
    outcomes.evaluateReadyOutcomes(candles[i].timestampUtc);
    const snapshot = engineer.computeLatestSnapshot({
      symbol: 'BTCUSDT',
      marketType: 'SPOT',
      symbolCandles: candles.slice(0, i + 1),
      btcCandles: candles.slice(0, i + 1),
      normalizer: pair.normalizer,
    });
    assert.equal(snapshot.isValidForPrediction, true, snapshot.validationReason ?? 'snapshot invalid');
    repo.saveFeatureSnapshot(snapshot);
    const champion = pair.champion.generateForecasts({
      snapshot,
      currentPrice: candles[i].close,
      confidenceMultiplier: 1,
    });
    const challenger = pair.challenger.generateForecasts({
      snapshot,
      currentPrice: candles[i].close,
      confidenceMultiplier: 1,
    });
    repo.insertPredictionsImmutable([...champion, ...chalBatchCheck(challenger)]);
    generated += champion.length + challenger.length;
  }

  function chalBatchCheck<T>(arr: T[]): T[] {
    assert.equal(arr.length, 10);
    return arr;
  }

  // Record HOLD decision against a sharp drop vs flat outcome before evaluation
  const pending = repo.getLatestBatchPredictions('BTCUSDT', 'SPOT', 'CHAMPION');
  const pDrop = pending[0];
  const pFlat = pending[1];
  decisions.recordDecision({ predictionId: pDrop.predictionId, userDecision: 'HOLD', decisionPrice: 100 });
  decisions.recordDecision({ predictionId: pFlat.predictionId, userDecision: 'HOLD', decisionPrice: 100 });

  decisions.evaluateDecisionsForPrediction(pDrop, {
    outcomeId: 'o-drop',
    predictionId: pDrop.predictionId,
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    horizon: pDrop.horizon,
    targetTimestampUtc: pDrop.targetTimestampUtc,
    actualClosePrice: 90,
    actualLogReturn: Math.log(0.9),
    actualPctReturn: -0.1,
    actualDirection: 'DOWN',
    directionalCorrect: false,
    priceError: -10,
    absPriceError: 10,
    returnError: 0,
    brierScore: 0.5,
    logLoss: 1.0,
    evaluatedAtUtc: pDrop.targetTimestampUtc,
  });

  decisions.evaluateDecisionsForPrediction(pFlat, {
    outcomeId: 'o-flat',
    predictionId: pFlat.predictionId,
    symbol: 'BTCUSDT',
    marketType: 'SPOT',
    horizon: pFlat.horizon,
    targetTimestampUtc: pFlat.targetTimestampUtc,
    actualClosePrice: 100.05,
    actualLogReturn: Math.log(1.0005),
    actualPctReturn: 0.0005,
    actualDirection: 'SIDEWAYS',
    directionalCorrect: true,
    priceError: 0,
    absPriceError: 0,
    returnError: 0,
    brierScore: 0.1,
    logLoss: 0.2,
    evaluatedAtUtc: pFlat.targetTimestampUtc,
  });

  const decRows = repo.getUserDecisions('BTCUSDT', 'SPOT', 20);
  const dropRow = decRows.find((r) => r.predictionId === pDrop.predictionId)!;
  const flatRow = decRows.find((r) => r.predictionId === pFlat.predictionId)!;
  assert.equal(dropRow.decisionCorrect, false, 'HOLD on -10% DOWN drop must be evaluated as INCORRECT');
  assert.equal(flatRow.decisionCorrect, true, 'HOLD within round-trip cost / SIDEWAYS must be CORRECT');

  const evaluated = outcomes.evaluateReadyOutcomes(candles[300].timestampUtc);
  assert.ok(generated >= 1200);
  assert.ok(evaluated.evaluatedCount > 0);
  const updateCount = repo.getLearningSummary('BTCUSDT', 'SPOT').modelUpdateCount;
  const repeated = outcomes.evaluateReadyOutcomes(candles[300].timestampUtc);
  assert.equal(repeated.trainedUpdates, 0);
  assert.equal(repo.getLearningSummary('BTCUSDT', 'SPOT').modelUpdateCount, updateCount);

  // Manifest schema normalization check
  learning.persistAll('BTCUSDT', 'SPOT');
  const manifest = storage.readManifest();
  const entry = manifest.entries['BTCUSDT:SPOT'];
  assert.ok(entry?.checksums?.champion && entry?.checksums?.challenger);

  assert.equal(db.checkIntegrity().ok, true);
  db.close();
});

test('buildProjectZipBuffer omits secret .env files', () => {
  const zipDir = fs.mkdtempSync(path.join(tmpDir, 'zip-check-'));
  fs.writeFileSync(path.join(zipDir, '.env'), 'SECRET=123');
  fs.writeFileSync(path.join(zipDir, '.env.example'), 'GEMINI_API_KEY="MY_GEMINI_API_KEY"');
  const { buffer, fileCount } = buildProjectZipBuffer(zipDir);
  assert.equal(fileCount, 1);
  assert.equal(buffer.includes(Buffer.from('.env.example')), true);
  assert.equal(buffer.includes(Buffer.from('SECRET=123')), false);
});
