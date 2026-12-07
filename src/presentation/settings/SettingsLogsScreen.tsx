import React from 'react';
import { fmtUtc } from '../shared/apiClient.ts';
import { useI18n } from '../shared/i18n.tsx';

export interface SettingsScreenData {
  config: Record<string, unknown>;
  integrity: { ok: boolean; details: string };
  checkpoints: {
    recoveryCheckpoint: unknown;
    syncCheckpoint: unknown;
    learningCheckpoint: unknown;
  };
}

export interface LogRow {
  id: number;
  timestampUtc: number;
  level: 'INFO' | 'WARN' | 'ERROR';
  module: string;
  message: string;
  detailsJson: string | null;
}

export const SettingsLogsScreen: React.FC<{
  settings: SettingsScreenData | null;
  logs: LogRow[];
  symbol: string;
  marketType: 'SPOT' | 'FUTURES';
  lookAheadResult: { passed: boolean; maxFeatureDiff: number; details: string } | null;
  onRunLookAheadAudit: () => void;
  onRefreshLogs: () => void;
  onDownload: (url: string, fallbackFilename: string) => void;
  busyAction: string | null;
}> = ({
  settings,
  logs,
  symbol,
  marketType,
  lookAheadResult,
  onRunLookAheadAudit,
  onRefreshLogs,
  onDownload,
  busyAction,
}) => {
  const { t } = useI18n();

  return (
    <div className="space-y-6">
      {/* Architecture & Integrity Checks */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
            <h2 className="text-base font-semibold text-slate-900">{t('settings.title')}</h2>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                onClick={() =>
                  onDownload(
                    `/api/export/performance?symbol=${symbol}&marketType=${marketType}`,
                    `performance_${symbol}_${marketType}.json`
                  )
                }
                disabled={busyAction !== null}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {t('settings.exportPerf')}
              </button>
              <button
                onClick={() =>
                  onDownload('/api/export/project', 'adaptive-candle-prediction-engine.zip')
                }
                disabled={busyAction !== null}
                className="px-3 py-1.5 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {t('settings.downloadZip')}
              </button>
              <button
                onClick={onRunLookAheadAudit}
                disabled={busyAction !== null}
                className="px-3 py-1.5 text-xs font-medium bg-slate-900 text-white rounded-md hover:bg-slate-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {t('settings.auditLookAhead')}
              </button>
            </div>
          </div>

          {lookAheadResult && (
            <div
              dir="ltr"
              className={`mb-3 p-3 rounded border text-xs font-mono text-start ${
                lookAheadResult.passed
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
              }`}
            >
              {lookAheadResult.details}
            </div>
          )}

          {settings ? (
            <div className="space-y-2 text-xs font-mono">
              <div className="flex justify-between gap-2 py-1 border-b border-slate-100">
                <span className="font-sans text-slate-500">{t('settings.integrityLabel')}</span>
                <span dir="ltr" className={settings.integrity.ok ? 'text-emerald-700' : 'text-rose-700'}>
                  {settings.integrity.details}
                </span>
              </div>
              <pre
                dir="ltr"
                className="p-3 bg-slate-50 border border-slate-200 rounded overflow-x-auto max-h-64 text-[11px] text-slate-800 text-start"
              >
                {JSON.stringify(settings.config, null, 2)}
              </pre>
            </div>
          ) : (
            <div className="text-xs text-slate-500">{t('settings.loadingSettings')}</div>
          )}
        </div>

        <div className="bg-white border border-slate-200 rounded-lg p-5">
          <h3 className="text-sm font-semibold text-slate-900 mb-3">
            {t('settings.checkpointsTitle')}
          </h3>
          {settings ? (
            <pre
              dir="ltr"
              className="p-3 bg-slate-50 border border-slate-200 rounded overflow-x-auto max-h-80 text-[11px] font-mono text-slate-800 text-start"
            >
              {JSON.stringify(settings.checkpoints, null, 2)}
            </pre>
          ) : (
            <div className="text-xs text-slate-500">{t('settings.loadingCheckpoints')}</div>
          )}
        </div>
      </div>

      {/* Application Logs */}
      <div className="bg-white border border-slate-200 rounded-lg p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <h3 className="text-sm font-semibold text-slate-900">{t('settings.logsTitle')}</h3>
          <button
            onClick={onRefreshLogs}
            className="px-3 py-1.5 text-xs font-medium border border-slate-300 rounded-md hover:bg-slate-50 text-slate-700 whitespace-nowrap shrink-0"
          >
            {t('settings.refreshLogs')}
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-start border-collapse text-xs">
            <thead>
              <tr className="border-b border-slate-200 text-slate-500">
                <th className="py-2 px-2 font-medium text-start">{t('learning.col.tsUtc')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('settings.col.level')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('settings.col.module')}</th>
                <th className="py-2 px-2 font-medium text-start">{t('settings.col.message')}</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
              {logs.map((l) => (
                <tr key={l.id}>
                  <td dir="ltr" className="py-1.5 px-2 text-slate-500 whitespace-nowrap text-start">
                    {fmtUtc(l.timestampUtc)}
                  </td>
                  <td
                    dir="ltr"
                    className={`py-1.5 px-2 font-semibold text-start ${
                      l.level === 'ERROR'
                        ? 'text-rose-700'
                        : l.level === 'WARN'
                          ? 'text-amber-700'
                          : 'text-slate-700'
                    }`}
                  >
                    {l.level}
                  </td>
                  <td dir="ltr" className="py-1.5 px-2 text-slate-800 text-start">
                    {l.module}
                  </td>
                  <td className="py-1.5 px-2 font-sans text-slate-700">{l.message}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
