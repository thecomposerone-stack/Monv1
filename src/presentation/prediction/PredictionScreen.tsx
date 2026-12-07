import React, { useState } from 'react';
import { fmtPct, fmtPrice, fmtUtc } from '../shared/apiClient.ts';
import { useI18n } from '../shared/i18n.tsx';

export interface PredictionItem {
  predictionId: string;
  timestampUtc: number;
  targetTimestampUtc: number;
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  currentPrice: number;
  modelVersion: string;
  modelRole: 'CHAMPION' | 'CHALLENGER';
  featureVersion: string;
  inputSnapshotId: string;
  horizon: number;
  predictedDirection: 'UP' | 'DOWN' | 'SIDEWAYS';
  probabilityUp: number;
  probabilityDown: number;
  probabilitySideways: number;
  predictedReturn: number;
  predictedPrice: number;
  lowerPredictionBound: number;
  upperPredictionBound: number;
  confidenceScore: number;
  predictionStatus: string;
  outcome: {
    actualClosePrice: number;
    actualLogReturn: number;
    actualPctReturn: number;
    actualDirection: 'UP' | 'DOWN' | 'SIDEWAYS';
    directionalCorrect: boolean;
    priceError: number;
    brierScore: number;
    logLoss: number;
  } | null;
}

export interface PredictionScreenData {
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  role: 'CHAMPION' | 'CHALLENGER';
  latestBatch: PredictionItem[];
  inputSnapshot: {
    snapshotId: string;
    timestampUtc: number;
    unavailableFeatures: string[];
    ewmaVolatility: number;
  } | null;
  history: PredictionItem[];
}

export const PredictionScreen: React.FC<{
  data: PredictionScreenData | null;
  role: 'CHAMPION' | 'CHALLENGER';
  onChangeRole: (role: 'CHAMPION' | 'CHALLENGER') => void;
}> = ({ data, role, onChangeRole }) => {
  const [horizonFilter, setHorizonFilter] = useState<number | 'ALL'>('ALL');
  const { t } = useI18n();
  const directionLabel = (d: 'UP' | 'DOWN' | 'SIDEWAYS') => t(`direction.${d}`);
  const roleLabel = (r: 'CHAMPION' | 'CHALLENGER') =>
    r === 'CHAMPION' ? t('chart.legendChamp') : t('chart.legendChal');
  const statusLabel = (s: string) => {
    const k = `common.${s.toLowerCase()}`;
    const tr = t(k);
    return tr === k ? s : tr;
  };

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
        {t('prediction.loading')}
      </div>
    );
  }

  const filteredHistory =
    horizonFilter === 'ALL'
      ? data.history
      : data.history.filter((h) => h.horizon === horizonFilter);

  return (
    <div className="space-y-6">
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">
              {t('prediction.batchTitle')}
            </h2>
            {data.latestBatch.length > 0 ? (
              <div className="text-xs text-slate-500 font-mono mt-0.5">
                {t('prediction.batchMeta', {
                  time: fmtUtc(data.latestBatch[0].timestampUtc),
                  price: `$${fmtPrice(data.latestBatch[0].currentPrice)}`,
                  model: data.latestBatch[0].modelVersion,
                  snap: data.latestBatch[0].inputSnapshotId.slice(0, 12),
                })}
              </div>
            ) : (
              <div className="text-xs text-slate-500 mt-0.5">
                {t('prediction.noForecastYet')}
              </div>
            )}
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
            {(['CHAMPION', 'CHALLENGER'] as const).map((r) => (
              <button
                key={r}
                onClick={() => onChangeRole(r)}
                className={`px-3 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
                  role === r ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {roleLabel(r)}
              </button>
            ))}
          </div>
        </div>

        {data.inputSnapshot && data.inputSnapshot.unavailableFeatures.length > 0 && (
          <div className="mb-4 px-3 py-2 bg-slate-50 border border-slate-200 rounded text-xs text-slate-600">
            {t('prediction.unavailableFeatures')}{' '}
            <span dir="ltr" className="font-mono text-slate-800">
              {data.inputSnapshot.unavailableFeatures.join(', ')}
            </span>
          </div>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2.5 px-2 font-medium text-start">{t('prediction.col.horizon')}</th>
                <th className="py-2.5 px-2 font-medium text-start">{t('prediction.col.targetUtc')}</th>
                <th className="py-2.5 px-2 font-medium text-start">{t('prediction.col.direction')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.pUp')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.pDown')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.pSide')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.expReturn')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.expPrice')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.interval90')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.conf')}</th>
                <th className="py-2.5 px-2 font-medium text-end">{t('prediction.col.actualOutcome')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {data.latestBatch.map((p) => (
                <tr key={p.predictionId} className="hover:bg-slate-50">
                  <td dir="ltr" className="py-2.5 px-2 font-semibold text-slate-900 text-start">
                    H{p.horizon}
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-slate-600 text-start whitespace-nowrap">
                    {fmtUtc(p.targetTimestampUtc)}
                  </td>
                  <td
                    className={`py-2.5 px-2 font-sans font-semibold ${
                      p.predictedDirection === 'UP'
                        ? 'text-emerald-700'
                        : p.predictedDirection === 'DOWN'
                          ? 'text-rose-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {directionLabel(p.predictedDirection)}
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-emerald-700">
                    {(p.probabilityUp * 100).toFixed(1)}%
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-rose-700">
                    {(p.probabilityDown * 100).toFixed(1)}%
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-amber-700">
                    {(p.probabilitySideways * 100).toFixed(1)}%
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-slate-900">
                    {fmtPct(p.predictedReturn)}
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-slate-900">
                    ${fmtPrice(p.predictedPrice)}
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-slate-600 whitespace-nowrap">
                    ${fmtPrice(p.lowerPredictionBound)} – ${fmtPrice(p.upperPredictionBound)}
                  </td>
                  <td dir="ltr" className="py-2.5 px-2 text-end text-slate-900">
                    {(p.confidenceScore * 100).toFixed(1)}%
                  </td>
                  <td className="py-2.5 px-2 text-end font-sans">
                    {p.outcome ? (
                      <span
                        className={
                          p.outcome.directionalCorrect ? 'text-emerald-700' : 'text-rose-700'
                        }
                      >
                        {directionLabel(p.outcome.actualDirection)} ·{' '}
                        <span dir="ltr" className="font-mono">
                          ${fmtPrice(p.outcome.actualClosePrice)}
                        </span>
                      </span>
                    ) : (
                      <span className="text-slate-400">{t('common.pending')}</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Immutable Ledger History */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-3 mb-4">
          <div>
            <h3 className="text-sm font-semibold text-slate-900">
              {t('prediction.ledgerTitle')}
            </h3>
            <p className="text-xs text-slate-500">{t('prediction.ledgerSub')}</p>
          </div>
          <div className="flex flex-wrap items-center gap-1">
            <button
              onClick={() => setHorizonFilter('ALL')}
              className={`px-2.5 py-1 text-xs rounded whitespace-nowrap shrink-0 ${
                horizonFilter === 'ALL'
                  ? 'bg-slate-900 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {t('common.all')}
            </button>
            {[1, 2, 3, 4, 5, 6, 7, 8, 9, 10].map((h) => (
              <button
                key={h}
                onClick={() => setHorizonFilter(h)}
                className={`px-2 py-1 text-xs rounded font-mono whitespace-nowrap shrink-0 ${
                  horizonFilter === h
                    ? 'bg-slate-900 text-white'
                    : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                }`}
              >
                H{h}
              </button>
            ))}
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.id')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.originUtc')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.h')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.pred')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('prediction.col.entryPrice')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('prediction.col.predPrice')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('prediction.col.actualClose')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.actualDir')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('prediction.col.brier')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.status')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {filteredHistory.slice(0, 60).map((item) => (
                <tr key={item.predictionId} className="hover:bg-slate-50">
                  <td dir="ltr" className="py-2 px-2 text-slate-500 text-start">
                    {item.predictionId.slice(0, 10)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-slate-700 text-start whitespace-nowrap">
                    {fmtUtc(item.timestampUtc)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-slate-900 text-start">
                    H{item.horizon}
                  </td>
                  <td
                    className={`py-2 px-2 font-sans font-semibold ${
                      item.predictedDirection === 'UP'
                        ? 'text-emerald-700'
                        : item.predictedDirection === 'DOWN'
                          ? 'text-rose-700'
                          : 'text-amber-700'
                    }`}
                  >
                    {directionLabel(item.predictedDirection)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(item.currentPrice)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(item.predictedPrice)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {item.outcome ? `$${fmtPrice(item.outcome.actualClosePrice)}` : '—'}
                  </td>
                  <td className="py-2 px-2 font-sans">
                    {item.outcome ? (
                      <span
                        className={
                          item.outcome.directionalCorrect ? 'text-emerald-700' : 'text-rose-700'
                        }
                      >
                        {directionLabel(item.outcome.actualDirection)}
                      </span>
                    ) : (
                      '—'
                    )}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {item.outcome ? item.outcome.brierScore.toFixed(4) : '—'}
                  </td>
                  <td className="py-2 px-2 font-sans text-slate-600">
                    {statusLabel(item.predictionStatus)}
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
