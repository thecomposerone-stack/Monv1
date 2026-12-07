import React from 'react';
import { fmtUtc } from '../shared/apiClient.ts';
import { useI18n } from '../shared/i18n.tsx';

export interface LearningScreenData {
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  summary: {
    totalCompleted: number;
    successfulDirectional: number;
    unsuccessfulDirectional: number;
    pendingOutcomes: number;
    modelUpdateCount: number;
    lastLearningTimestampUtc: number | null;
  };
  championVersion: string;
  challengerVersion: string;
  championSamples: number;
  challengerSamples: number;
  events: Array<{
    eventId: string;
    timestampUtc: number;
    horizon: number;
    modelVersion: string;
    modelRole: 'CHAMPION' | 'CHALLENGER';
    predictionId: string;
    sampleWeight: number;
    lossBefore: number;
    lossAfter: number;
    samplesAfter: number;
  }>;
  driftEvents: Array<{
    regimeId: string;
    timestampUtc: number;
    regimeType: string;
    detector: string;
    metricName: string;
    metricValue: number;
    thresholdValue: number;
    confidenceMultiplier: number;
    details: string;
  }>;
  registry: Array<{
    modelVersion: string;
    role: string;
    createdAtUtc: number;
    promotedAtUtc: number | null;
    totalSamplesTrained: number;
    notes: string | null;
  }>;
}

export const LearningScreen: React.FC<{ data: LearningScreenData | null }> = ({ data }) => {
  const { t } = useI18n();

  if (!data) {
    return (
      <div className="bg-white border border-slate-200 rounded-lg p-6 text-sm text-slate-500">
        {t('learning.loading')}
      </div>
    );
  }

  const regimeLabel = (reg: string) => {
    const key = `regime.${reg}`;
    const tr = t(key);
    return tr === key ? reg : tr;
  };

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">{t('learning.completedObs')}</div>
          <div dir="ltr" className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 text-start">
            {data.summary.totalCompleted}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">{t('learning.hits')}</div>
          <div dir="ltr" className="mt-1 text-xl font-semibold font-mono tabular-nums text-emerald-700 text-start">
            {data.summary.successfulDirectional}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">{t('learning.misses')}</div>
          <div dir="ltr" className="mt-1 text-xl font-semibold font-mono tabular-nums text-rose-700 text-start">
            {data.summary.unsuccessfulDirectional}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">{t('learning.pending')}</div>
          <div dir="ltr" className="mt-1 text-xl font-semibold font-mono tabular-nums text-slate-900 text-start">
            {data.summary.pendingOutcomes}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">{t('learning.updates')}</div>
          <div dir="ltr" className="mt-1 text-xl font-semibold font-mono tabular-nums text-blue-700 text-start">
            {data.summary.modelUpdateCount}
          </div>
        </div>
        <div className="bg-white border border-slate-200 rounded-lg p-4">
          <div className="text-xs text-slate-500">{t('learning.lastUpdate')}</div>
          <div dir="ltr" className="mt-1 text-xs font-mono tabular-nums text-slate-900 text-start">
            {fmtUtc(data.summary.lastLearningTimestampUtc)}
          </div>
        </div>
      </div>

      {/* Drift Events */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h2 className="text-base font-semibold text-slate-900">{t('learning.driftTitle')}</h2>
        <p className="text-xs text-slate-500 mt-0.5 mb-3">{t('learning.driftSub')}</p>
        {data.driftEvents.length === 0 ? (
          <div className="text-sm text-slate-500 py-3">{t('learning.noDrift')}</div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-start border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 text-slate-500">
                  <th className="py-2 px-2 font-medium text-start">{t('learning.col.tsUtc')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('learning.col.regime')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('learning.col.detector')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('learning.col.metricVsThresh')}</th>
                  <th className="py-2 px-2 font-medium text-end">{t('learning.col.confMult')}</th>
                  <th className="py-2 px-2 font-medium text-start">{t('learning.col.details')}</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                {data.driftEvents.map((d) => (
                  <tr key={d.regimeId}>
                    <td dir="ltr" className="py-2 px-2 text-slate-700 text-start whitespace-nowrap">
                      {fmtUtc(d.timestampUtc)}
                    </td>
                    <td className="py-2 px-2 font-sans font-semibold text-amber-700">
                      {regimeLabel(d.regimeType)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-slate-700 text-start">
                      {d.detector}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end text-slate-900">
                      {d.metricValue.toFixed(4)} / {d.thresholdValue.toFixed(4)}
                    </td>
                    <td dir="ltr" className="py-2 px-2 text-end">
                      {d.confidenceMultiplier.toFixed(2)}x
                    </td>
                    <td className="py-2 px-2 font-sans text-slate-600">{d.details}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Chronological Learning Ledger */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          {t('learning.ledgerTitle')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.updateUtc')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.role')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.version')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('prediction.col.h')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.predId')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('learning.col.weight')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('learning.col.lossBefore')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('learning.col.lossAfter')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('learning.col.samples')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {data.events.slice(0, 50).map((e) => (
                <tr key={e.eventId}>
                  <td dir="ltr" className="py-2 px-2 text-slate-600 text-start whitespace-nowrap">
                    {fmtUtc(e.timestampUtc)}
                  </td>
                  <td className="py-2 px-2 font-sans font-semibold text-slate-900">
                    {e.modelRole === 'CHAMPION' ? t('chart.legendChamp') : t('chart.legendChal')}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-slate-700 text-start">
                    {e.modelVersion}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-start">
                    H{e.horizon}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-slate-500 text-start">
                    {e.predictionId.slice(0, 10)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {e.sampleWeight.toFixed(2)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {e.lossBefore.toFixed(4)}
                  </td>
                  <td
                    dir="ltr"
                    className={`py-2 px-2 text-end ${
                      e.lossAfter <= e.lossBefore ? 'text-emerald-700' : 'text-slate-700'
                    }`}
                  >
                    {e.lossAfter.toFixed(4)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {e.samplesAfter}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {/* Model Registry */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <h3 className="text-sm font-semibold text-slate-900 mb-3">
          {t('learning.registryTitle')}
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.version')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.role')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.createdUtc')}</th>
                <th className="py-2 px-2 font-medium text-end">{t('learning.col.totalUpdates')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.notes')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {data.registry.map((m) => (
                <tr key={m.modelVersion}>
                  <td dir="ltr" className="py-2 px-2 text-slate-900 text-start">
                    {m.modelVersion}
                  </td>
                  <td className="py-2 px-2 font-semibold text-blue-700">{m.role}</td>
                  <td dir="ltr" className="py-2 px-2 text-slate-600 text-start whitespace-nowrap">
                    {fmtUtc(m.createdAtUtc)}
                  </td>
                  <td dir="ltr" className="py-2 px-2 text-end">
                    {m.totalSamplesTrained}
                  </td>
                  <td className="py-2 px-2 font-sans text-slate-600">{m.notes ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
