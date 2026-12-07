import React, { useCallback, useEffect, useState } from 'react';
import {
  Activity,
  BarChart3,
  BookOpen,
  Database,
  GitBranch,
  KeyRound,
  Layers,
  Lock,
  RefreshCw,
  Settings,
} from 'lucide-react';
import { DashboardData, DashboardScreen } from './presentation/dashboard/DashboardScreen.tsx';
import { DatasetScreen, DatasetScreenData } from './presentation/dataset/DatasetScreen.tsx';
import { LearningScreen, LearningScreenData } from './presentation/learning/LearningScreen.tsx';
import {
  PerformanceScreen,
  PerformanceScreenData,
} from './presentation/model_performance/PerformanceScreen.tsx';
import {
  PredictionScreen,
  PredictionScreenData,
} from './presentation/prediction/PredictionScreen.tsx';
import { DecisionScreen, DecisionScreenData } from './presentation/risk/DecisionScreen.tsx';
import {
  LogRow,
  SettingsLogsScreen,
  SettingsScreenData,
} from './presentation/settings/SettingsLogsScreen.tsx';
import {
  apiDownload,
  apiGet,
  apiPost,
  checkAuthStatus,
  clearAccessToken,
  getAccessToken,
  MarketType,
  onAuthRequired,
  ScreenKey,
  setAccessToken,
  UnauthorizedError,
} from './presentation/shared/apiClient.ts';
import { I18nProvider, Lang, useI18n } from './presentation/shared/i18n.tsx';

const NAV_ITEMS: Array<{ key: ScreenKey; icon: typeof Activity; labelKey: string }> = [
  { key: 'dashboard', icon: Activity, labelKey: 'nav.dashboard' },
  { key: 'predictions', icon: Layers, labelKey: 'nav.predictions' },
  { key: 'learning', icon: GitBranch, labelKey: 'nav.learning' },
  { key: 'performance', icon: BarChart3, labelKey: 'nav.performance' },
  { key: 'dataset', icon: Database, labelKey: 'nav.dataset' },
  { key: 'decisions', icon: BookOpen, labelKey: 'nav.decisions' },
  { key: 'settings', icon: Settings, labelKey: 'nav.settings' },
];

const LanguageToggle: React.FC = () => {
  const { lang, setLang } = useI18n();
  const options: Array<{ code: Lang; label: string }> = [
    { code: 'en', label: 'EN' },
    { code: 'ar', label: 'عربي' },
  ];
  return (
    <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md" aria-label="Language / اللغة">
      {options.map((opt) => (
        <button
          key={opt.code}
          onClick={() => setLang(opt.code)}
          className={`flex-1 px-3 py-1 text-xs font-medium rounded whitespace-nowrap shrink-0 ${
            lang === opt.code ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
          }`}
        >
          {opt.label}
        </button>
      ))}
    </div>
  );
};

export default function App() {
  return (
    <I18nProvider>
      <AppShell />
    </I18nProvider>
  );
}

function AppShell() {
  const { t, dir, lang } = useI18n();
  const [screen, setScreen] = useState<ScreenKey>('dashboard');
  const [symbol, setSymbol] = useState<string>('BTCUSDT');
  const [marketType, setMarketType] = useState<MarketType>('SPOT');
  const [predictionRole, setPredictionRole] = useState<'CHAMPION' | 'CHALLENGER'>('CHAMPION');

  const [dashboardData, setDashboardData] = useState<DashboardData | null>(null);
  const [predictionData, setPredictionData] = useState<PredictionScreenData | null>(null);
  const [learningData, setLearningData] = useState<LearningScreenData | null>(null);
  const [performanceData, setPerformanceData] = useState<PerformanceScreenData | null>(null);
  const [datasetData, setDatasetData] = useState<DatasetScreenData | null>(null);
  const [decisionData, setDecisionData] = useState<DecisionScreenData | null>(null);
  const [settingsData, setSettingsData] = useState<SettingsScreenData | null>(null);
  const [logsData, setLogsData] = useState<LogRow[]>([]);
  const [lookAheadResult, setLookAheadResult] = useState<{
    passed: boolean;
    maxFeatureDiff: number;
    details: string;
  } | null>(null);

  const [loading, setLoading] = useState<boolean>(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'info' | 'error'; text: string } | null>(null);

  const [authRequired, setAuthRequired] = useState<boolean>(false);
  const [authModalOpen, setAuthModalOpen] = useState<boolean>(false);
  const [tokenInput, setTokenInput] = useState<string>('');
  const [authError, setAuthError] = useState<string | null>(null);
  const [authVerifying, setAuthVerifying] = useState<boolean>(false);
  const fetchSeqRef = React.useRef<number>(0);

  useEffect(() => {
    const unsubscribe = onAuthRequired(() => {
      setAuthRequired(true);
      setAuthModalOpen(true);
    });
    void checkAuthStatus().then((status) => {
      setAuthRequired(status.authRequired);
      if (status.authRequired && !getAccessToken()) {
        setAuthModalOpen(true);
      }
    });
    return unsubscribe;
  }, []);

  const fetchActiveScreen = useCallback(async () => {
    const seq = ++fetchSeqRef.current;
    try {
      const dash = await apiGet<DashboardData>(
        `/api/dashboard?symbol=${symbol}&marketType=${marketType}`
      );
      if (seq !== fetchSeqRef.current) return;
      setDashboardData(dash);

      if (screen === 'predictions') {
        const res = await apiGet<PredictionScreenData>(
          `/api/predictions?symbol=${symbol}&marketType=${marketType}&role=${predictionRole}`
        );
        if (seq !== fetchSeqRef.current) return;
        setPredictionData(res);
      } else if (screen === 'learning') {
        const res = await apiGet<LearningScreenData>(
          `/api/learning?symbol=${symbol}&marketType=${marketType}`
        );
        if (seq !== fetchSeqRef.current) return;
        setLearningData(res);
      } else if (screen === 'performance') {
        const res = await apiGet<PerformanceScreenData>(
          `/api/performance?symbol=${symbol}&marketType=${marketType}`
        );
        if (seq !== fetchSeqRef.current) return;
        setPerformanceData(res);
      } else if (screen === 'dataset') {
        const res = await apiGet<DatasetScreenData>(
          `/api/dataset?symbol=${symbol}&marketType=${marketType}`
        );
        if (seq !== fetchSeqRef.current) return;
        setDatasetData(res);
      } else if (screen === 'decisions') {
        const res = await apiGet<DecisionScreenData>(
          `/api/decisions?symbol=${symbol}&marketType=${marketType}`
        );
        if (seq !== fetchSeqRef.current) return;
        setDecisionData(res);
      } else if (screen === 'settings') {
        const [setRes, logRes] = await Promise.all([
          apiGet<SettingsScreenData>('/api/settings'),
          apiGet<{ logs: LogRow[] }>('/api/logs?limit=100'),
        ]);
        if (seq !== fetchSeqRef.current) return;
        setSettingsData(setRes);
        setLogsData(logRes.logs);
      }
    } catch (err) {
      if (seq !== fetchSeqRef.current) return;
      if (err instanceof UnauthorizedError) {
        setAuthRequired(true);
        setAuthModalOpen(true);
      } else {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.loadFail'),
        });
      }
    } finally {
      if (seq === fetchSeqRef.current) {
        setLoading(false);
      }
    }
  }, [screen, symbol, marketType, predictionRole, t]);

  useEffect(() => {
    setLoading(true);
    void fetchActiveScreen();
    const timer = setInterval(() => {
      void fetchActiveScreen();
    }, 15_000);
    return () => clearInterval(timer);
  }, [fetchActiveScreen]);

  const handleAuthSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError(null);
    setAuthVerifying(true);
    setAccessToken(tokenInput);
    try {
      await apiGet('/api/health');
      setAuthModalOpen(false);
      setTokenInput('');
      setNotice(null);
      await fetchActiveScreen();
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        clearAccessToken();
        setAuthError(t('auth.invalid'));
      } else {
        setAuthError(err instanceof Error ? err.message : t('auth.invalid'));
      }
    } finally {
      setAuthVerifying(false);
    }
  };

  const handleLockSession = () => {
    clearAccessToken();
    setAuthError(null);
    setAuthModalOpen(true);
  };

  const handleDownload = async (url: string, fallbackFilename: string) => {
    setBusyAction('download');
    try {
      await apiDownload(url, fallbackFilename);
    } catch (err) {
      if (err instanceof UnauthorizedError) {
        setAuthModalOpen(true);
      } else {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.exportFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRunCycle = async () => {
    setBusyAction('cycle');
    try {
      const res = await apiPost<{
        predictionsGenerated: number;
        outcomesEvaluated: number;
        modelUpdates: number;
      }>('/api/pipeline/tick');
      setNotice({
        type: 'info',
        text: t('notice.cycleDone', {
          pred: res.predictionsGenerated,
          eval: res.outcomesEvaluated,
          upd: res.modelUpdates,
        }),
      });
      await fetchActiveScreen();
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.cycleFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleStartBackfill = async (hours: number) => {
    setBusyAction('backfill');
    try {
      const res = await apiPost<{ started: boolean; message?: string }>('/api/sync/backfill', {
        symbol,
        marketType,
        hours,
      });
      setNotice({
        type: 'info',
        text: res.started
          ? t('notice.backfillStarted', {
              symbol,
              market: marketType,
              hours: hours.toLocaleString('en-US'),
            })
          : res.message ?? t('notice.backfillAlready'),
      });
      await fetchActiveScreen();
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.backfillFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleBackupDb = async () => {
    setBusyAction('backup');
    try {
      const res = await apiPost<{ fileName: string }>('/api/dataset/backup');
      setNotice({ type: 'info', text: t('notice.backupCreated', { file: res.fileName }) });
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.backupFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleEvaluateModels = async () => {
    setBusyAction('evaluate');
    try {
      const res = await apiPost<{
        comparison: { decision: string; reason: string };
      }>('/api/models/evaluate', { symbol, marketType, autoAct: true });
      const decKey = `decision.${res.comparison.decision}`;
      const decTranslated = t(decKey) === decKey ? res.comparison.decision : t(decKey);
      setNotice({
        type: 'info',
        text: t('notice.evalResult', {
          decision: decTranslated,
          reason: res.comparison.reason,
        }),
      });
      await fetchActiveScreen();
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.evalFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleRollbackChampion = async () => {
    setBusyAction('rollback');
    try {
      const res = await apiPost<{ rolledBackFrom: string; restoredVersion: string }>(
        '/api/models/rollback',
        { symbol, marketType, reason: 'Operator-initiated rollback' }
      );
      setNotice({
        type: 'info',
        text: t('notice.rollbackDone', {
          from: res.rolledBackFrom,
          to: res.restoredVersion,
        }),
      });
      await fetchActiveScreen();
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.rollbackFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const handleSubmitDecision = async (
    predictionId: string,
    userDecision: 'BUY' | 'SELL' | 'HOLD',
    decisionPrice?: number
  ) => {
    try {
      await apiPost('/api/decisions', { predictionId, userDecision, decisionPrice });
      setNotice({
        type: 'info',
        text: t('notice.decisionSaved', {
          choice: t(`decisions.action.${userDecision}`),
          id: predictionId.slice(0, 10),
        }),
      });
      await fetchActiveScreen();
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.decisionFail'),
        });
      }
    }
  };

  const handleRunLookAheadAudit = async () => {
    setBusyAction('audit');
    try {
      const res = await apiPost<{
        result: { passed: boolean; maxFeatureDiff: number; details: string };
      }>('/api/models/audit-lookahead', { symbol, marketType });
      setLookAheadResult(res.result);
    } catch (err) {
      if (!(err instanceof UnauthorizedError)) {
        setNotice({
          type: 'error',
          text: err instanceof Error ? err.message : t('notice.auditFail'),
        });
      }
    } finally {
      setBusyAction(null);
    }
  };

  const symbols = dashboardData?.availableSymbols ?? ['BTCUSDT', 'ETHUSDT'];
  const unlocked = Boolean(getAccessToken());

  return (
    <div lang={lang} dir={dir} className="min-h-screen flex flex-col lg:flex-row bg-slate-50 text-slate-900">
      {/* Sidebar Navigation */}
      <aside className="w-full lg:w-60 bg-white border-b lg:border-b-0 lg:border-e border-slate-200 shrink-0">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-slate-900 whitespace-nowrap">
              {t('app.title')}
            </div>
            <div className="text-xs text-slate-500 mt-0.5 font-mono">
              {t('app.subtitle')}
            </div>
          </div>
        </div>
        <div className="px-3 pt-3">
          <LanguageToggle />
        </div>
        <nav className="p-3 flex lg:flex-col gap-1 overflow-x-auto">
          {NAV_ITEMS.map(({ key, labelKey, icon: Icon }) => {
            const active = screen === key;
            return (
              <button
                key={key}
                onClick={() => setScreen(key)}
                className={`flex items-center gap-2.5 px-3 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap shrink-0 ${
                  active
                    ? 'bg-slate-900 text-white'
                    : 'text-slate-600 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{t(labelKey)}</span>
              </button>
            );
          })}
        </nav>
      </aside>

      {/* Main Content */}
      <div className="flex-1 flex flex-col min-w-0">
        {/* Top Control Bar */}
        <header className="bg-white border-b border-slate-200 px-6 py-3 flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {symbols.map((sym) => (
                <button
                  key={sym}
                  onClick={() => setSymbol(sym)}
                  className={`px-3 py-1 text-xs font-mono font-medium rounded whitespace-nowrap shrink-0 ${
                    symbol === sym
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {sym}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-1 p-1 bg-slate-100 rounded-md">
              {(['SPOT', 'FUTURES'] as const).map((mkt) => (
                <button
                  key={mkt}
                  onClick={() => setMarketType(mkt)}
                  className={`px-3 py-1 text-xs font-mono font-medium rounded whitespace-nowrap shrink-0 ${
                    marketType === mkt
                      ? 'bg-white text-slate-900 shadow-sm'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  {mkt}
                </button>
              ))}
            </div>
          </div>

          <div className="flex items-center gap-2 shrink-0">
            {authRequired && (
              <button
                onClick={unlocked ? handleLockSession : () => setAuthModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 whitespace-nowrap shrink-0"
              >
                {unlocked ? (
                  <Lock className="w-3.5 h-3.5 shrink-0" />
                ) : (
                  <KeyRound className="w-3.5 h-3.5 shrink-0" />
                )}
                <span>{unlocked ? t('header.signOut') : t('header.unlock')}</span>
              </button>
            )}
            <button
              onClick={() => void handleRunCycle()}
              disabled={busyAction !== null}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 shrink-0 ${busyAction === 'cycle' ? 'animate-spin' : ''}`} />
              <span>{busyAction === 'cycle' ? t('header.runningCycle') : t('header.runCycle')}</span>
            </button>
          </div>
        </header>

        {/* Status / Action Notice */}
        {notice && (
          <div
            className={`mx-6 mt-4 px-4 py-2.5 rounded-md border text-xs flex items-center justify-between ${
              notice.type === 'error'
                ? 'bg-rose-50 border-rose-200 text-rose-800'
                : 'bg-blue-50 border-blue-200 text-blue-900'
            }`}
          >
            <span>{notice.text}</span>
            <button
              onClick={() => setNotice(null)}
              className="ms-4 font-medium underline shrink-0"
            >
              {t('notice.dismiss')}
            </button>
          </div>
        )}

        <main className="flex-1 p-6 max-w-7xl w-full">
          {screen === 'dashboard' && (
            <DashboardScreen
              data={dashboardData}
              loading={loading}
              onNavigatePredictions={() => setScreen('predictions')}
            />
          )}
          {screen === 'predictions' && (
            <PredictionScreen
              data={predictionData}
              role={predictionRole}
              onChangeRole={setPredictionRole}
            />
          )}
          {screen === 'learning' && <LearningScreen data={learningData} />}
          {screen === 'performance' && (
            <PerformanceScreen
              data={performanceData}
              onEvaluateModels={() => void handleEvaluateModels()}
              onRollbackChampion={() => void handleRollbackChampion()}
              busyAction={busyAction}
            />
          )}
          {screen === 'dataset' && (
            <DatasetScreen
              data={datasetData}
              onStartBackfill={(h) => void handleStartBackfill(h)}
              onBackupDb={() => void handleBackupDb()}
              onDownload={(url, fname) => void handleDownload(url, fname)}
              busyAction={busyAction}
            />
          )}
          {screen === 'decisions' && (
            <DecisionScreen
              data={decisionData}
              currentPrice={dashboardData?.currentPrice ?? null}
              onSubmitDecision={handleSubmitDecision}
            />
          )}
          {screen === 'settings' && (
            <SettingsLogsScreen
              settings={settingsData}
              logs={logsData}
              symbol={symbol}
              marketType={marketType}
              lookAheadResult={lookAheadResult}
              onRunLookAheadAudit={() => void handleRunLookAheadAudit()}
              onRefreshLogs={() => void fetchActiveScreen()}
              onDownload={(url, fname) => void handleDownload(url, fname)}
              busyAction={busyAction}
            />
          )}
        </main>
      </div>

      {/* Inline Session Authentication Modal (in-memory only token) */}
      {authModalOpen && (
        <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
          <form
            onSubmit={(e) => void handleAuthSubmit(e)}
            className="w-full max-w-md bg-white border border-slate-200 rounded-lg p-6 shadow-lg space-y-4"
          >
            <div className="flex items-start gap-3">
              <KeyRound className="w-5 h-5 text-blue-700 mt-0.5 shrink-0" />
              <div>
                <h2 className="text-base font-semibold text-slate-900">{t('auth.title')}</h2>
                <p className="text-xs text-slate-500 mt-1">{t('auth.subtitle')}</p>
              </div>
            </div>

            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1.5">
                {t('auth.label')}
              </label>
              <input
                type="password"
                dir="ltr"
                autoFocus
                required
                value={tokenInput}
                onChange={(e) => setTokenInput(e.target.value)}
                placeholder={t('auth.placeholder')}
                className="w-full border border-slate-300 rounded-md px-3 py-2 text-xs font-mono bg-white text-slate-900 focus:outline-none focus:border-blue-700"
              />
            </div>

            {authError && (
              <div className="px-3 py-2 rounded border border-rose-200 bg-rose-50 text-xs text-rose-800">
                {authError}
              </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
              <button
                type="submit"
                disabled={authVerifying || !tokenInput.trim()}
                className="px-4 py-2 text-xs font-medium bg-blue-700 text-white rounded-md hover:bg-blue-800 disabled:opacity-50 whitespace-nowrap shrink-0"
              >
                {authVerifying ? t('auth.verifying') : t('auth.submit')}
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
