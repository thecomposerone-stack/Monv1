import React from 'react';
import { fmtPct, fmtPrice, fmtUtc } from '../shared/apiClient.ts';
import { HorizonBarChart } from '../shared/Charts.tsx';
import { useI18n } from '../shared/i18n.tsx';

export interface MetricsObj {
  scopeLabel: string;
  sampleCount: number;
  directionalAccuracy: number;
  balancedAccuracy: number;
  macroPrecision: number;
  macroRecall: number;
  macroF1: number;
  brierScore: number;
  logLoss: number;
  calibrationError: number;
  maePrice: number;
  rmsePrice: number;
  maeReturn: number;
  maxDrawdown: number;
  feeAdjustedReturn: number;
  highConfidenceThreshold: number;
  highConfidenceSampleCount: number;
  feeAdjustedReturnHighConfidence: number;
  highConfidenceMaxDrawdown: number;
  baselineMajorityAccuracy: number;
  baselinePersistenceAccuracy: number;
}

export interface PortfolioSimSummary {
  sampleCount: number;
  tradedCount: number;
  rejectedForExposureCount: number;
  maxConcurrentPositionsObserved: number;
  totalReturn: number;
  maxDrawdown: number;
  finalEquity: number;
  totalFeesAndSlippage: number;
  totalFundingCost: number;
}

export interface PerformanceScreenData {
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  overallChampion: MetricsObj;
  overallChallenger: MetricsObj;
  byHorizon: Array<{ horizon: number; champion: MetricsObj; challenger: MetricsObj }>;
  byRegime: Array<{ regime: string; metrics: MetricsObj }>;
  evaluationHistory: Array<{
    evaluationId: string;
    timestampUtc: number;
    championVersion: string;
    challengerVersion: string;
    sampleCount: number;
    decision: string;
    reason: string;
  }>;
  spotVsFutures: {
    spot: MetricsObj;
    futures: MetricsObj;
  };
  portfolioSimulation?: {
    note: string;
    champion: PortfolioSimSummary;
    challenger: PortfolioSimSummary;
  };
}

export const PerformanceScreen: React.FC<{
  data: PerformanceScreenData | null;
  onEvaluateModels: () => void;
  onRollbackChampion: () => void;
  busyAction: string | null;
}> = ({ data, onEvaluateModels, onRollbackChampion, busyAction }) => {
  const { t } = useI18n();

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
        {t('perf.loading')}
      </div>
    );
  }

  const c = data.overallChampion;
  const ch = data.overallChallenger;
  const sim = data.portfolioSimulation;

  const regimeLabel = (reg: string) => {
    const key = `regime.${reg}`;
    const tr = t(key);
    return tr === key ? reg : tr;
  };
  const decisionLabel = (dec: string) => {
    const key = `decision.${dec}`;
    const tr = t(key);
    return tr === key ? dec : tr;
  };

  return (
    <div className="space-y-6">
      {/* Top Champion vs Challenger Summary */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex flex-wrap items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="text-base font-semibold text-slate-900">{t('perf.title')}</h2>
            <p className="text-xs text-slate-500 mt-0.5">{t('perf.subtitle')}</p>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={onEvaluateModels}
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {busyAction === 'evaluate' ? t('perf.evaluating') : t('perf.runValidation')}
            </button>
            <button
              onClick={onRollbackChampion}
              disabled={busyAction !== null}
              className="px-3.5 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              {busyAction === 'rollback' ? t('perf.rollingBack') : t('perf.rollback')}
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('perf.col.metric')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.champion')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.challenger')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.context')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">{t('perf.row.samples')}</td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {c.sampleCount}
                </td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {ch.sampleCount}
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.samplesCtx')}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">{t('perf.row.dirAcc')}</td>
                <td dir="ltr" className="py-2 px-2 text-end font-semibold">
                  {(c.directionalAccuracy * 100).toFixed(2)}%
                </td>
                <td dir="ltr" className="py-2 px-2 text-end font-semibold">
                  {(ch.directionalAccuracy * 100).toFixed(2)}%
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.majPersist', {
                    maj: (c.baselineMajorityAccuracy * 100).toFixed(1),
                    per: (c.baselinePersistenceAccuracy * 100).toFixed(1),
                  })}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">{t('perf.row.balF1')}</td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {(c.balancedAccuracy * 100).toFixed(2)}% / {c.macroF1.toFixed(3)}
                </td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {(ch.balancedAccuracy * 100).toFixed(2)}% / {ch.macroF1.toFixed(3)}
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.precRec', {
                    prec: c.macroPrecision.toFixed(3),
                    rec: c.macroRecall.toFixed(3),
                  })}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">{t('perf.row.brierLog')}</td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {c.brierScore.toFixed(4)} / {c.logLoss.toFixed(4)}
                </td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {ch.brierScore.toFixed(4)} / {ch.logLoss.toFixed(4)}
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.ece', { ece: (c.calibrationError * 100).toFixed(2) })}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">{t('perf.row.maeRmse')}</td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  ${fmtPrice(c.maePrice)} / ${fmtPrice(c.rmsePrice)}
                </td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  ${fmtPrice(ch.maePrice)} / ${fmtPrice(ch.rmsePrice)}
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.retMae', { mae: (c.maeReturn * 100).toFixed(3) })}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">{t('perf.row.simReturn')}</td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {fmtPct(c.feeAdjustedReturn)} / {(c.maxDrawdown * 100).toFixed(2)}%
                </td>
                <td dir="ltr" className="py-2 px-2 text-end">
                  {fmtPct(ch.feeAdjustedReturn)} / {(ch.maxDrawdown * 100).toFixed(2)}%
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.costModel')}
                </td>
              </tr>
              <tr>
                <td className="py-2 px-2 font-sans text-slate-700">
                  {t('perf.row.highConf', {
                    thr: Math.round((c.highConfidenceThreshold ?? 0.6) * 100),
                  })}
                </td>
                <td dir="ltr" className="py-2 px-2 text-end font-semibold text-blue-800">
                  {fmtPct(c.feeAdjustedReturnHighConfidence)} /{' '}
                  {((c.highConfidenceMaxDrawdown ?? 0) * 100).toFixed(2)}%
                </td>
                <td dir="ltr" className="py-2 px-2 text-end font-semibold text-blue-800">
                  {fmtPct(ch.feeAdjustedReturnHighConfidence)} /{' '}
                  {((ch.highConfidenceMaxDrawdown ?? 0) * 100).toFixed(2)}%
                </td>
                <td className="py-2 px-2 font-sans text-end text-slate-500">
                  {t('perf.row.highConfCtx', {
                    cN: c.highConfidenceSampleCount ?? 0,
                    chN: ch.highConfidenceSampleCount ?? 0,
                  })}
                </td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>

      {/* Realistic Overlapping Portfolio Simulation */}
      {sim && (
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">{t('perf.portfolioTitle')}</h3>
          <p className="text-xs text-slate-500 mt-0.5 mb-3">{t('perf.portfolioSub')}</p>
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-2 font-medium text-start">{t('perf.col.metric')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.champion')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.challenger')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                <tr>
                  <td className="py-2 px-2 font-sans text-slate-700">{t('perf.port.traded')}</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {sim.champion.tradedCount} / {sim.champion.rejectedForExposureCount}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {sim.challenger.tradedCount} / {sim.challenger.rejectedForExposureCount}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-2 font-sans text-slate-700">{t('perf.port.maxConc')}</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {sim.champion.maxConcurrentPositionsObserved}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {sim.challenger.maxConcurrentPositionsObserved}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-2 font-sans text-slate-700">{t('perf.port.costs')}</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(sim.champion.totalFeesAndSlippage * 100).toFixed(2)}% /{' '}
                    {(sim.champion.totalFundingCost * 100).toFixed(2)}%
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(sim.challenger.totalFeesAndSlippage * 100).toFixed(2)}% /{' '}
                    {(sim.challenger.totalFundingCost * 100).toFixed(2)}%
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-2 font-sans text-slate-700">{t('perf.port.totalReturn')}</td>
                  <td
                    dir="ltr"
                    className={`py-2 px-2 text-end font-semibold ${
                      sim.champion.totalReturn >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {fmtPct(sim.champion.totalReturn)}
                  </td>
                  <td
                    dir="ltr"
                    className={`py-2 px-2 text-end font-semibold ${
                      sim.challenger.totalReturn >= 0 ? 'text-emerald-700' : 'text-rose-700'
                    }`}
                  >
                    {fmtPct(sim.challenger.totalReturn)}
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-2 font-sans text-slate-700">{t('perf.port.maxDd')}</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(sim.champion.maxDrawdown * 100).toFixed(2)}%
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(sim.challenger.maxDrawdown * 100).toFixed(2)}%
                  </td>
                </tr>
                <tr>
                  <td className="py-2 px-2 font-sans text-slate-700">{t('perf.port.finalEquity')}</td>
                  <td dir="ltr" className="py-2 px-2 text-end font-semibold text-slate-900">
                    {sim.champion.finalEquity.toFixed(4)}x
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end font-semibold text-slate-900">
                    {sim.challenger.finalEquity.toFixed(4)}x
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Horizon Accuracy Chart & Breakdown */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900">
            {t('perf.horizonChartTitle')}
          </h3>
          <p className="text-xs text-slate-500 mb-3">{t('perf.horizonChartSub')}</p>
          <HorizonBarChart
            rows={data.byHorizon.map((row) => ({
              label: `H${row.horizon}`,
              championAcc: row.champion.directionalAccuracy,
              challengerAcc: row.challenger.directionalAccuracy,
            }))}
          />
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            {t('perf.regimeTitle')}
          </h3>
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-2 font-medium text-start">{t('perf.col.segment')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.n')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.acc')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.brier')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.mae')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {data.byRegime.map((r) => (
                  <tr key={r.regime}>
                    <td className="py-2 px-2 font-sans text-slate-800">{regimeLabel(r.regime)}</td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      {r.metrics.sampleCount}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      {(r.metrics.directionalAccuracy * 100).toFixed(1)}%
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      {r.metrics.brierScore.toFixed(4)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      ${fmtPrice(r.metrics.maePrice)}
                    </td>
                  </tr>
                ))}
                <tr className="bg-slate-50">
                  <td className="py-2 px-2 font-mono text-slate-900 font-semibold">SPOT</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {data.spotVsFutures.spot.sampleCount}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(data.spotVsFutures.spot.directionalAccuracy * 100).toFixed(1)}%
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {data.spotVsFutures.spot.brierScore.toFixed(4)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(data.spotVsFutures.spot.maePrice)}
                  </td>
                </tr>
                <tr className="bg-slate-50">
                  <td className="py-2 px-2 font-mono text-slate-900 font-semibold">FUTURES</td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {data.spotVsFutures.futures.sampleCount}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(data.spotVsFutures.futures.directionalAccuracy * 100).toFixed(1)}%
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {data.spotVsFutures.futures.brierScore.toFixed(4)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(data.spotVsFutures.futures.maePrice)}
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>
      </div>

      {/* Per-Horizon Detailed Metrics Table */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          {t('perf.perHorizonTitle')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('perf.col.horizon')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.samples')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.dirAcc')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.baseMaj')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.brier')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.logLoss')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.maeUsd')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.rmseUsd')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('perf.col.feeAdj')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {data.byHorizon.map(({ horizon, champion }) => (
                <tr key={horizon}>
                  <td dir="ltr" className="py-2 px-2 font-semibold text-start">
                    H{horizon}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {champion.sampleCount}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {(champion.directionalAccuracy * 100).toFixed(2)}%
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end text-slate-500">
                    {(champion.baselineMajorityAccuracy * 100).toFixed(2)}%
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {champion.brierScore.toFixed(4)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {champion.logLoss.toFixed(4)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(champion.maePrice)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    ${fmtPrice(champion.rmsePrice)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {fmtPct(champion.feeAdjustedReturn)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Champion/Challenger Evaluation Log */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">{t('perf.auditTitle')}</h3>
        {data.evaluationHistory.length === 0 ? (
          <div className="text-xs text-slate-500">{t('perf.noEvals')}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-2 font-medium text-start">{t('learning.col.tsUtc')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('perf.col.decision')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('perf.col.matchedN')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('perf.col.reason')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {data.evaluationHistory.map((ev) => (
                  <tr key={ev.evaluationId}>
                    <td dir="ltr" className="py-2 px-2 font-mono tabular-nums text-slate-600 text-start whitespace-nowrap">
                      {fmtUtc(ev.timestampUtc)}
                    </td>
                    <td className="py-2 px-2 font-semibold text-slate-900">
                      {decisionLabel(ev.decision)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 font-mono tabular-nums text-end">
                      {ev.sampleCount}
                    </td>
                    <td className="py-2 px-2 text-slate-700">{ev.reason}</td>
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
