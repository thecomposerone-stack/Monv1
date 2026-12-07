import React from 'react';
import { Radio, Wifi, WifiOff } from 'lucide-react';
import { fmtPct, fmtPrice, fmtUtc } from '../shared/apiClient.ts';
import { PriceAndForecastChart } from '../shared/Charts.tsx';
import { useI18n } from '../shared/i18n.tsx';

export interface DashboardData {
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  availableSymbols: string[];
  currentPrice: number | null;
  liveTicker: {
    lastPrice: number;
    bestBid: number | null;
    bestAsk: number | null;
    fundingRate: number | null;
    openInterest: number | null;
    updatedAtUtc: number;
  } | null;
  latestClosedCandle: {
    timestampUtc: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    openInterest: number | null;
    fundingRate: number | null;
    dataQualityFlags: string[];
  } | null;
  recentCandles: Array<{
    timestampUtc: number;
    open: number;
    high: number;
    low: number;
    close: number;
  }>;
  wsHealth: {
    SPOT_WS: { status: string; lastMessageUtc: number | null; reconnectCount: number };
    FUTURES_WS: { status: string; lastMessageUtc: number | null; reconnectCount: number };
  };
  modelInfo: {
    championVersion: string;
    challengerVersion: string;
    championSamplesTrained: number;
    challengerSamplesTrained: number;
    ewmaHourlyVolatility: number;
    featureVersion: string;
  };
  latestPredictions: Array<{
    predictionId: string;
    horizon: number;
    timestampUtc: number;
    targetTimestampUtc: number;
    predictedDirection: 'UP' | 'DOWN' | 'SIDEWAYS';
    probabilityUp: number;
    probabilityDown: number;
    probabilitySideways: number;
    predictedReturn: number;
    predictedPrice: number;
    lowerPredictionBound: number;
    upperPredictionBound: number;
    confidenceScore: number;
  }>;
  learningSummary: {
    totalCompleted: number;
    successfulDirectional: number;
    unsuccessfulDirectional: number;
    pendingOutcomes: number;
    modelUpdateCount: number;
    lastLearningTimestampUtc: number | null;
  };
  currentRegime: string;
  memoryRssMb: number;
}

export const DashboardScreen: React.FC<{
  data: DashboardData | null;
  loading: boolean;
  onNavigatePredictions: () => void;
}> = ({ data, loading, onNavigatePredictions }) => {
  const { t } = useI18n();

  if (loading && !data) {
    return (
      <div className="space-y-4">
        <div className="h-28 bg-white border border-slate-200 rounded-lg animate-pulse" />
        <div className="h-72 bg-white border border-slate-200 rounded-lg animate-pulse" />
      </div>
    );
  }

  if (!data) {
    return (
      <div className="p-6 bg-white border border-slate-200 rounded-lg text-sm text-slate-600">
        {t('dashboard.loadError')}
      </div>
    );
  }

  const directionLabel = (d: 'UP' | 'DOWN' | 'SIDEWAYS') => t(`direction.${d}`);
  const wsStatusLabel = (status: string) => {
    const key = `ws.${status}`;
    const translated = t(key);
    return translated === key ? status : translated;
  };
  const regimeLabel = (reg: string) => {
    const key = `regime.${reg}`;
    const translated = t(key);
    return translated === key ? reg : translated;
  };

  const h1 = data.latestPredictions.find((p) => p.horizon === 1) ?? null;
  const h10 = data.latestPredictions.find((p) => p.horizon === 10) ?? null;
  const activeWs =
    data.marketType === 'SPOT' ? data.wsHealth.SPOT_WS : data.wsHealth.FUTURES_WS;
  const winRate =
    data.learningSummary.totalCompleted > 0
      ? data.learningSummary.successfulDirectional / data.learningSummary.totalCompleted
      : null;

  return (
    <div className="space-y-6">
      {/* Primary KPI Strip */}
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">
            {t('dashboard.priceLabel', { symbol: data.symbol, market: data.marketType })}
          </div>
          <div
            dir="ltr"
            className="mt-1.5 text-3xl font-bold font-mono tabular-nums text-slate-900 tracking-tight text-start"
          >
            ${fmtPrice(data.currentPrice)}
          </div>
          <div dir="ltr" className="mt-2 text-xs text-slate-500 font-mono tabular-nums text-start">
            {data.liveTicker
              ? t('dashboard.liveTick', {
                  time: new Date(data.liveTicker.updatedAtUtc).toISOString().slice(11, 19),
                })
              : data.latestClosedCandle
                ? t('dashboard.lastClosed', { time: fmtUtc(data.latestClosedCandle.timestampUtc) })
                : t('dashboard.awaitingFeed')}
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">{t('dashboard.connectionStatus')}</div>
          <div className="mt-1.5 flex items-center gap-2">
            {activeWs.status === 'CONNECTED' ? (
              <Wifi className="w-4 h-4 text-emerald-700 shrink-0" />
            ) : activeWs.status === 'CONNECTING' ? (
              <Radio className="w-4 h-4 text-amber-700 shrink-0" />
            ) : (
              <WifiOff className="w-4 h-4 text-rose-700 shrink-0" />
            )}
            <span className="text-lg font-semibold text-slate-900">
              {wsStatusLabel(activeWs.status)}
            </span>
          </div>
          <div className="mt-2 text-xs text-slate-500">
            {t('dashboard.regime')}:{' '}
            <span className="font-medium text-slate-800">{regimeLabel(data.currentRegime)}</span> ·{' '}
            {t('dashboard.reconnects')}:{' '}
            <span dir="ltr" className="font-mono tabular-nums text-slate-700">
              {activeWs.reconnectCount}
            </span>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">{t('dashboard.latestH1')}</div>
          {h1 ? (
            <>
              <div className="mt-1.5 flex items-baseline gap-2">
                <span
                  className={`text-xl font-semibold ${
                    h1.predictedDirection === 'UP'
                      ? 'text-emerald-700'
                      : h1.predictedDirection === 'DOWN'
                        ? 'text-rose-700'
                        : 'text-amber-700'
                  }`}
                >
                  {directionLabel(h1.predictedDirection)}
                </span>
                <span dir="ltr" className="text-base font-mono tabular-nums text-slate-900">
                  ${fmtPrice(h1.predictedPrice)}
                </span>
              </div>
              <div className="mt-2 text-xs text-slate-500 font-mono tabular-nums">
                <span dir="ltr">{fmtPct(h1.predictedReturn)}</span> · {t('dashboard.confShort')}{' '}
                <span dir="ltr">{(h1.confidenceScore * 100).toFixed(1)}%</span>
              </div>
            </>
          ) : (
            <div className="mt-2 text-sm text-slate-500">{t('dashboard.pendingCandles')}</div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="text-xs text-slate-500">{t('dashboard.championModel')}</div>
          <div dir="ltr" className="mt-1.5 text-sm font-mono font-semibold text-slate-900 truncate text-start">
            {data.modelInfo.championVersion}
          </div>
          <div className="mt-2 text-xs text-slate-500 font-mono tabular-nums">
            {t('dashboard.updates')}: <span dir="ltr">{data.learningSummary.modelUpdateCount}</span> ·{' '}
            {t('dashboard.acc')}:{' '}
            <span dir="ltr">{winRate !== null ? `${(winRate * 100).toFixed(1)}%` : '—'}</span>
          </div>
        </div>
      </div>

      {/* Trajectory Chart + Latest Closed Candle Details */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-3 mb-3">
            <div>
              <h2 className="text-base font-semibold text-slate-900">
                {t('dashboard.chartTitle')}
              </h2>
              <p className="text-xs text-slate-500">
                {t('dashboard.chartSubtitle', {
                  vol: (data.modelInfo.ewmaHourlyVolatility * 100).toFixed(3),
                  featureVersion: data.modelInfo.featureVersion,
                })}
              </p>
            </div>
            <button
              onClick={onNavigatePredictions}
              className="px-3 py-1.5 text-xs font-medium text-blue-700 border border-blue-200 rounded-md hover:bg-blue-50 whitespace-nowrap shrink-0"
            >
              {t('dashboard.inspectTable')}
            </button>
          </div>
          <PriceAndForecastChart
            candles={data.recentCandles}
            forecasts={data.latestPredictions}
            currentPrice={data.currentPrice}
          />
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5 flex flex-col justify-between">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t('dashboard.marketState')}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{t('dashboard.marketStateSub')}</p>
            <dl className="mt-4 divide-y divide-slate-100 text-sm">
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">{t('dashboard.originCandle')}</dt>
                <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                  {data.latestClosedCandle ? fmtUtc(data.latestClosedCandle.timestampUtc) : '—'}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">{t('dashboard.h10Target')}</dt>
                <dd className="font-mono tabular-nums text-slate-900">
                  {h10 ? (
                    <>
                      <span dir="ltr">${fmtPrice(h10.predictedPrice)}</span> ({directionLabel(h10.predictedDirection)})
                    </>
                  ) : (
                    '—'
                  )}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">{t('dashboard.pendingEval')}</dt>
                <dd className="font-mono tabular-nums text-slate-900">
                  {t('dashboard.pendingEvalUnit', { n: data.learningSummary.pendingOutcomes })}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">{t('dashboard.completedOutcomes')}</dt>
                <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                  {data.learningSummary.totalCompleted}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">{t('dashboard.wsStatus')}</dt>
                <dd className="text-xs font-medium text-slate-900">
                  {wsStatusLabel(data.wsHealth.SPOT_WS.status)} /{' '}
                  {wsStatusLabel(data.wsHealth.FUTURES_WS.status)}
                </dd>
              </div>
              <div className="py-2 flex justify-between gap-2">
                <dt className="text-slate-500">{t('dashboard.memory')}</dt>
                <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                  {data.memoryRssMb} MB
                </dd>
              </div>
            </dl>
          </div>

          {data.marketType === 'FUTURES' && data.latestClosedCandle && (
            <div className="mt-4 pt-3 border-t border-slate-100 text-xs text-slate-500 space-y-1">
              <div className="flex justify-between gap-2">
                <span>{t('dashboard.fundingRate')}</span>
                <span dir="ltr" className="font-mono tabular-nums text-slate-800">
                  {data.latestClosedCandle.fundingRate !== null
                    ? `${(data.latestClosedCandle.fundingRate * 100).toFixed(4)}%`
                    : t('dashboard.unavailable')}
                </span>
              </div>
              <div className="flex justify-between gap-2">
                <span>{t('dashboard.openInterest')}</span>
                <span dir="ltr" className="font-mono tabular-nums text-slate-800">
                  {data.latestClosedCandle.openInterest !== null
                    ? data.latestClosedCandle.openInterest.toLocaleString('en-US')
                    : t('dashboard.unavailable')}
                </span>
              </div>
            </div>
          )}
        </div>
      </div>

      {/* H1-H10 Quick Strip */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          {t('dashboard.summaryTitle')}
        </h3>
        {data.latestPredictions.length === 0 ? (
          <div className="text-sm text-slate-500 py-4">{t('dashboard.noForecast')}</div>
        ) : (
          <div className="grid grid-cols-2 sm:grid-cols-5 lg:grid-cols-10 gap-3">
            {data.latestPredictions.map((p) => (
              <div key={p.predictionId} className="border border-slate-200 rounded-md p-3">
                <div dir="ltr" className="text-xs font-mono text-slate-500 text-start">
                  H{p.horizon}
                </div>
                <div
                  className={`mt-1 text-sm font-semibold ${
                    p.predictedDirection === 'UP'
                      ? 'text-emerald-700'
                      : p.predictedDirection === 'DOWN'
                        ? 'text-rose-700'
                        : 'text-amber-700'
                  }`}
                >
                  {directionLabel(p.predictedDirection)}
                </div>
                <div dir="ltr" className="mt-1 text-xs font-mono tabular-nums text-slate-900 text-start">
                  ${fmtPrice(p.predictedPrice)}
                </div>
                <div dir="ltr" className="text-[11px] font-mono tabular-nums text-slate-500 text-start">
                  {fmtPct(p.predictedReturn)}
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
};
