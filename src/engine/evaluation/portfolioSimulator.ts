import { safeDivide } from '../../core/utilities/math.ts';
import type { PredictionWithOutcome } from '../../domain/prediction/types.ts';

export interface PortfolioSimConfig {
  feeRate: number;
  slippageRate: number;
  maxConcurrentPositions: number;
  positionSizeFraction?: number;
  fundingRatePer8h?: number;
}

export interface PortfolioSimResult {
  sampleCount: number;
  tradedCount: number;
  rejectedForExposureCount: number;
  finalEquity: number;
  totalReturn: number;
  maxDrawdown: number;
  maxConcurrentPositionsObserved: number;
  totalFundingCost: number;
  totalFeesAndSlippage: number;
}

interface OpenPosition {
  openUtc: number;
  closeUtc: number;
  direction: 'UP' | 'DOWN';
  sizeFraction: number;
  marketType: 'SPOT' | 'FUTURES';
  actualPctReturn: number;
}

const FUNDING_INTERVAL_MS = 8 * 3_600_000;

export function simulatePortfolio(
  items: PredictionWithOutcome[],
  config: PortfolioSimConfig
): PortfolioSimResult {
  const maxConcurrent = Math.max(1, Math.floor(config.maxConcurrentPositions));
  const sizeFraction = config.positionSizeFraction ?? 1 / maxConcurrent;
  const fundingRatePer8h = config.fundingRatePer8h ?? 0;
  const roundTripCost = 2 * (config.feeRate + config.slippageRate);

  const directional = items.filter(
    (it) => it.outcome !== null && (it.predictedDirection === 'UP' || it.predictedDirection === 'DOWN')
  );
  const sampleCount = directional.length;

  if (sampleCount === 0) {
    return {
      sampleCount: 0,
      tradedCount: 0,
      rejectedForExposureCount: 0,
      finalEquity: 1,
      totalReturn: 0,
      maxDrawdown: 0,
      maxConcurrentPositionsObserved: 0,
      totalFundingCost: 0,
      totalFeesAndSlippage: 0,
    };
  }

  const candidates = [...directional].sort((a, b) => a.timestampUtc - b.timestampUtc);

  const open: OpenPosition[] = [];
  let tradedCount = 0;
  let rejectedForExposureCount = 0;
  let maxConcurrentObserved = 0;
  let totalFundingCost = 0;
  let totalFeesAndSlippage = 0;

  let equity = 1;
  let peakEquity = 1;
  let maxDrawdown = 0;

  type Event = { t: number; kind: 'OPEN' | 'CLOSE'; item: PredictionWithOutcome };
  const events: Event[] = [];
  for (const it of candidates) {
    events.push({ t: it.timestampUtc, kind: 'OPEN', item: it });
  }
  events.sort((a, b) => a.t - b.t || (a.kind === 'CLOSE' ? -1 : 1));

  function settlePosition(pos: OpenPosition): void {
    const rawReturn = pos.direction === 'UP' ? pos.actualPctReturn : -pos.actualPctReturn;
    const fees = roundTripCost * pos.sizeFraction;
    totalFeesAndSlippage += fees;

    let fundingCost = 0;
    if (pos.marketType === 'FUTURES' && fundingRatePer8h !== 0) {
      const heldMs = Math.max(0, pos.closeUtc - pos.openUtc);
      const fundingPeriods = Math.floor(heldMs / FUNDING_INTERVAL_MS);
      const sign = pos.direction === 'UP' ? 1 : -1;
      fundingCost = fundingPeriods * fundingRatePer8h * sign * pos.sizeFraction;
      totalFundingCost += fundingCost;
    }

    const positionPnlFraction = pos.sizeFraction * rawReturn - fees - fundingCost;
    equity *= Math.max(0.01, 1 + positionPnlFraction);
    if (equity > peakEquity) peakEquity = equity;
    const dd = safeDivide(peakEquity - equity, peakEquity);
    if (dd > maxDrawdown) maxDrawdown = dd;
  }

  for (const ev of events) {
    for (let i = open.length - 1; i >= 0; i--) {
      if (open[i].closeUtc <= ev.t) {
        settlePosition(open[i]);
        open.splice(i, 1);
      }
    }

    if (ev.kind !== 'OPEN') continue;
    const it = ev.item;
    const direction = it.predictedDirection as 'UP' | 'DOWN';

    if (open.length >= maxConcurrent) {
      rejectedForExposureCount += 1;
      continue;
    }

    open.push({
      openUtc: it.timestampUtc,
      closeUtc: it.targetTimestampUtc,
      direction,
      sizeFraction,
      marketType: it.marketType,
      actualPctReturn: it.outcome!.actualPctReturn,
    });
    tradedCount += 1;
    maxConcurrentObserved = Math.max(maxConcurrentObserved, open.length);
  }

  for (const pos of open) settlePosition(pos);

  return {
    sampleCount,
    tradedCount,
    rejectedForExposureCount,
    finalEquity: equity,
    totalReturn: equity - 1,
    maxDrawdown,
    maxConcurrentPositionsObserved: maxConcurrentObserved,
    totalFundingCost,
    totalFeesAndSlippage,
  };
}
