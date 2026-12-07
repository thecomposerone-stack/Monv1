import React, { useState } from 'react';
import { fmtPct, fmtPrice, fmtUtc } from '../shared/apiClient.ts';
import { useI18n } from '../shared/i18n.tsx';

export interface DecisionScreenData {
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  decisions: Array<{
    decisionId: string;
    predictionId: string;
    horizon: number;
    userDecision: 'BUY' | 'SELL' | 'HOLD';
    decisionTimestampUtc: number;
    decisionPrice: number;
    actualDirection: string | null;
    actualClosePrice: number | null;
    grossReturn: number | null;
    netRealizedReturn: number | null;
    decisionCorrect: boolean | null;
    status: string;
  }>;
  analytics: {
    totalDecisions: number;
    evaluatedDecisions: number;
    buyCount: number;
    sellCount: number;
    holdCount: number;
    userAccuracy: number;
    modelFollowAccuracy: number;
    userNetCumulativeReturn: number;
    modelOnlyNetReturn: number;
    alphaOverModel: number;
  };
  latestPredictions: Array<{
    predictionId: string;
    horizon: number;
    currentPrice: number;
    predictedDirection: string;
    predictedPrice: number;
    confidenceScore: number;
    targetTimestampUtc: number;
  }>;
}

export const DecisionScreen: React.FC<{
  data: DecisionScreenData | null;
  currentPrice: number | null;
  onSubmitDecision: (predictionId: string, decision: 'BUY' | 'SELL' | 'HOLD', price?: number) => Promise<void>;
}> = ({ data, currentPrice, onSubmitDecision }) => {
  const { t } = useI18n();
  const [selectedPredictionId, setSelectedPredictionId] = useState<string>('');
  const [submitting, setSubmitting] = useState(false);

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
        {t('decisions.loading')}
      </div>
    );
  }

  const directionLabel = (d: string) => {
    const k = `direction.${d}`;
    const tr = t(k);
    return tr === k ? d : tr;
  };
  const actionLabel = (choice: 'BUY' | 'SELL' | 'HOLD') => t(`decisions.action.${choice}`);
  const statusLabel = (s: string) => {
    const k = `common.${s.toLowerCase()}`;
    const tr = t(k);
    return tr === k ? s : tr;
  };

  const effectivePredId =
    selectedPredictionId || data.latestPredictions[0]?.predictionId || '';
  const selectedPred =
    data.latestPredictions.find((p) => p.predictionId === effectivePredId) ?? null;

  const handleRecord = async (choice: 'BUY' | 'SELL' | 'HOLD') => {
    if (!effectivePredId) return;
    setSubmitting(true);
    try {
      await onSubmitDecision(
        effectivePredId,
        choice,
        currentPrice ?? selectedPred?.currentPrice
      );
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Manual Decision Entry + Analytics */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h2 className="text-base font-semibold text-slate-900">
            {t('decisions.title', { symbol: data.symbol, market: data.marketType })}
          </h2>
          <p className="text-xs text-slate-500 mt-0.5">{t('decisions.subtitle')}</p>

          <div className="mt-4 space-y-3">
            <label className="block text-xs font-medium text-slate-700">
              {t('decisions.selectHorizon')}
            </label>
            <select
              value={effectivePredId}
              onChange={(e) => setSelectedPredictionId(e.target.value)}
              className="w-full border border-slate-300 rounded-md px-3 py-2 text-xs font-mono bg-white text-slate-900"
            >
              {data.latestPredictions.length === 0 ? (
                <option value="">{t('decisions.noActive')}</option>
              ) : (
                data.latestPredictions.map((p) => (
                  <option key={p.predictionId} value={p.predictionId}>
                    H{p.horizon} · {directionLabel(p.predictedDirection)} · ${fmtPrice(p.predictedPrice)} ·{' '}
                    {fmtUtc(p.targetTimestampUtc)}
                  </option>
                ))
              )}
            </select>

            {selectedPred && (
              <div className="text-xs font-mono text-slate-600 bg-slate-50 border border-slate-200 rounded p-3">
                {t('decisions.meta', {
                  id: selectedPred.predictionId.slice(0, 16),
                  price: fmtPrice(currentPrice ?? selectedPred.currentPrice),
                  dir: directionLabel(selectedPred.predictedDirection),
                  conf: (selectedPred.confidenceScore * 100).toFixed(1),
                })}
              </div>
            )}

            <div className="grid grid-cols-3 gap-3 pt-2">
              <button
                onClick={() => void handleRecord('BUY')}
                disabled={!effectivePredId || submitting}
                className="py-2.5 px-4 text-xs sm:text-sm font-semibold rounded-md bg-emerald-700 text-white hover:bg-emerald-800 disabled:opacity-50 whitespace-nowrap"
              >
                {actionLabel('BUY')}
              </button>
              <button
                onClick={() => void handleRecord('HOLD')}
                disabled={!effectivePredId || submitting}
                className="py-2.5 px-4 text-xs sm:text-sm font-semibold rounded-md bg-slate-700 text-white hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap"
              >
                {actionLabel('HOLD')}
              </button>
              <button
                onClick={() => void handleRecord('SELL')}
                disabled={!effectivePredId || submitting}
                className="py-2.5 px-4 text-xs sm:text-sm font-semibold rounded-md bg-rose-700 text-white hover:bg-rose-800 disabled:opacity-50 whitespace-nowrap"
              >
                {actionLabel('SELL')}
              </button>
            </div>
          </div>
        </div>

        {/* User Decision vs Market Model Quality */}
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">{t('decisions.analyticsTitle')}</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-3">{t('decisions.analyticsSub')}</p>
          <dl className="divide-y divide-slate-100 text-sm">
            <div className="py-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t('decisions.totalDec')}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                {data.analytics.totalDecisions} ({data.analytics.buyCount} /{' '}
                {data.analytics.holdCount} / {data.analytics.sellCount})
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t('decisions.userAcc')}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                {(data.analytics.userAccuracy * 100).toFixed(2)}%
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t('decisions.modelAcc')}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                {(data.analytics.modelFollowAccuracy * 100).toFixed(2)}%
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t('decisions.userNet')}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                {fmtPct(data.analytics.userNetCumulativeReturn)}
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t('decisions.modelNet')}</dt>
              <dd dir="ltr" className="font-mono tabular-nums text-slate-900">
                {fmtPct(data.analytics.modelOnlyNetReturn)}
              </dd>
            </div>
            <div className="py-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t('decisions.alpha')}</dt>
              <dd
                dir="ltr"
                className={`font-mono tabular-nums font-semibold ${
                  data.analytics.alphaOverModel >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {fmtPct(data.analytics.alphaOverModel)}
              </dd>
            </div>
          </dl>
        </div>
      </div>

      {/* Decision History Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          {t('decisions.historyTitle')}
        </h3>
        {data.decisions.length === 0 ? (
          <div className="text-xs text-slate-500">{t('decisions.noneYet')}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-2 font-medium text-start">{t('learning.col.tsUtc')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('prediction.col.h')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('decisions.col.decision')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('decisions.col.entryPrice')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('decisions.col.actualClose')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('decisions.col.actualDir')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('decisions.col.netReturn')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('decisions.col.correctness')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('prediction.col.status')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {data.decisions.map((d) => (
                  <tr key={d.decisionId}>
                    <td dir="ltr" className="py-2 px-2 text-slate-700 text-start whitespace-nowrap">
                      {fmtUtc(d.decisionTimestampUtc)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-start">
                      H{d.horizon}
                    </td>
                    <td className="py-2 px-2 font-sans font-semibold">
                      {actionLabel(d.userDecision)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      ${fmtPrice(d.decisionPrice)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      {d.actualClosePrice !== null ? `$${fmtPrice(d.actualClosePrice)}` : '—'}
                    </td>
                    <td className="py-2 px-2 font-sans">
                      {d.actualDirection ? directionLabel(d.actualDirection) : '—'}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      {d.netRealizedReturn !== null ? fmtPct(d.netRealizedReturn) : '—'}
                    </td>
                    <td className="py-2 px-2 font-sans font-medium">
                      {d.decisionCorrect === null ? (
                        '—'
                      ) : d.decisionCorrect ? (
                        <span className="text-emerald-700">{t('decisions.correct')}</span>
                      ) : (
                        <span className="text-rose-700">{t('decisions.incorrect')}</span>
                      )}
                    </td>
                    <td className="py-2 px-2 font-sans text-slate-500">
                      {statusLabel(d.status)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
};
