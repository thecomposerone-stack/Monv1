import React from 'react';
import { fmtPrice, fmtUtc } from '../shared/apiClient.ts';
import { useI18n } from '../shared/i18n.tsx';

export interface DatasetScreenData {
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  targetHours: number;
  preferredHours: number;
  coveragePct: number;
  stats: {
    count: number;
    earliestUtc: number | null;
    latestUtc: number | null;
    missingGaps: number;
    missingSamples: number[];
  };
  syncStates: Array<{
    symbol: string;
    marketType: 'SPOT' | 'FUTURES';
    totalCandles: number;
    missingCount: number;
    status: string;
    lastSyncedTimestampUtc: number;
    lastError: string | null;
  }>;
  candles: Array<{
    timestampUtc: number;
    open: number;
    high: number;
    low: number;
    close: number;
    volume: number;
    openInterest: number | null;
    fundingRate: number | null;
    longShortRatio: number | null;
    dataQualityFlags: string[];
  }>;
  featureVersion: string;
  featureAvailability: Array<{
    name: string;
    available: boolean;
    latestRawValue: number | null;
  }>;
  syncInProgress: boolean;
}

export const DatasetScreen: React.FC<{
  data: DatasetScreenData | null;
  onStartBackfill: (hours: number) => void;
  onBackupDb: () => void;
  onDownload: (url: string, fallbackFilename: string) => void;
  busyAction: string | null;
}> = ({ data, onStartBackfill, onBackupDb, onDownload, busyAction }) => {
  const { t } = useI18n();

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
        {t('dataset.loading')}
      </div>
    );
  }

  const yearsCovered = data.stats.count / 8760;

  return (
    <div className="space-y-6">
      {/* Coverage & Actions */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {t('dataset.title', { symbol: data.symbol, market: data.marketType })}
            </h2>
            <p className="text-xs text-slate-500 mt-0.5 font-mono tabular-nums">
              {t('dataset.coverageLine', {
                count: data.stats.count.toLocaleString('en-US'),
                yrs: yearsCovered.toFixed(2),
                gaps: data.stats.missingGaps,
                earliest: fmtUtc(data.stats.earliestUtc),
                latest: fmtUtc(data.stats.latestUtc),
              })}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              onClick={() => onStartBackfill(data.targetHours)}
              disabled={data.syncInProgress || busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {data.syncInProgress ? t('dataset.syncing') : t('dataset.sync2y')}
            </button>
            <button
              onClick={() => onStartBackfill(data.preferredHours)}
              disabled={data.syncInProgress || busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {t('dataset.sync3y')}
            </button>
            <button
              onClick={onBackupDb}
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {t('dataset.backupDb')}
            </button>
            <button
              onClick={() =>
                onDownload(
                  `/api/export/datasets?symbol=${data.symbol}&marketType=${data.marketType}`,
                  `dataset_${data.symbol}_${data.marketType}.csv`
                )
              }
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {t('dataset.exportCandles')}
            </button>
            <button
              onClick={() =>
                onDownload(
                  `/api/export/predictions?symbol=${data.symbol}&marketType=${data.marketType}`,
                  `predictions_${data.symbol}_${data.marketType}.csv`
                )
              }
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {t('dataset.exportPreds')}
            </button>
            <button
              onClick={() =>
                onDownload('/api/export/project', 'adaptive-candle-prediction-engine.zip')
              }
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {t('dataset.downloadZip')}
            </button>
          </div>
        </div>

        {/* Coverage progress bar */}
        <div className="mt-4">
          <div className="flex justify-between text-xs text-slate-600 font-mono tabular-nums mb-1">
            <span>
              {t('dataset.progressLabel', { hours: data.targetHours.toLocaleString('en-US') })}
            </span>
            <span dir="ltr">{data.coveragePct.toFixed(1)}%</span>
          </div>
          <div className="w-full h-2 bg-slate-100 rounded-sm overflow-hidden">
            <div
              className="h-full bg-blue-700 transition-all"
              style={{ width: `${Math.min(100, data.coveragePct)}%` }}
            />
          </div>
        </div>
      </div>

      {/* Multi-Pair Sync Status */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          {t('dataset.syncPairsTitle')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('dataset.col.symbol')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('dataset.col.market')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('dataset.col.status')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.candles')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.gaps')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('dataset.col.lastCandle')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('dataset.col.error')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {data.syncStates.map((s) => (
                <tr key={`${s.symbol}-${s.marketType}`}>
                  <td dir="ltr" className="py-2 px-2 font-semibold text-slate-900 text-start">
                    {s.symbol}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-start">
                    {s.marketType}
                  </td>
                  <td className="py-2 px-2">{s.status}</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {s.totalCandles.toLocaleString('en-US')}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {s.missingCount}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-slate-600 text-start whitespace-nowrap">
                    {fmtUtc(s.lastSyncedTimestampUtc)}
                  </td>
                  <td className="py-2 px-2 font-sans text-rose-700">{s.lastError ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Feature Availability Matrix */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900">
          {t('dataset.featuresTitle', { version: data.featureVersion })}
        </h3>
        <p className="text-xs text-slate-500 mt-0.5 mb-3">{t('dataset.featuresSub')}</p>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2 text-xs font-mono">
          {data.featureAvailability.map((f) => (
            <div
              key={f.name}
              className="flex items-center justify-between px-2.5 py-1.5 border border-slate-200 rounded gap-2"
            >
              <span dir="ltr" className="truncate text-slate-800">
                {f.name}
              </span>
              <span
                className={
                  f.available
                    ? 'font-sans text-emerald-700 font-medium shrink-0'
                    : 'font-sans text-amber-700 font-medium shrink-0'
                }
              >
                {f.available ? t('dataset.featureOk') : t('common.na')}
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Raw Candle Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">{t('dataset.rawTitle')}</h3>
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.tsUtc')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.open')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.high')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.low')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.close')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.volume')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.funding')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('dataset.col.oi')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('dataset.col.flags')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {data.candles.map((c) => (
                <tr key={c.timestampUtc}>
                  <td dir="ltr" className="py-2 px-2 text-slate-700 text-start whitespace-nowrap">
                    {fmtUtc(c.timestampUtc)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(c.open)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(c.high)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(c.low)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end font-semibold">
                    ${fmtPrice(c.close)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {c.volume.toFixed(2)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {c.fundingRate !== null ? (
                      `${(c.fundingRate * 100).toFixed(4)}%`
                    ) : (
                      <span className="font-sans text-slate-400">{t('common.na')}</span>
                    )}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {c.openInterest !== null ? (
                      c.openInterest.toFixed(0)
                    ) : (
                      <span className="font-sans text-slate-400">{t('common.na')}</span>
                    )}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-slate-500 text-start">
                    {c.dataQualityFlags.join(', ')}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
