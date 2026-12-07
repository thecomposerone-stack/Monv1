import React from 'react';
import { fmtPrice } from './apiClient.ts';
import { useI18n } from './i18n.tsx';

interface CandlePoint {
  timestampUtc: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

interface ForecastPoint {
  horizon: number;
  targetTimestampUtc: number;
  predictedPrice: number;
  lowerPredictionBound: number;
  upperPredictionBound: number;
  predictedDirection: 'UP' | 'DOWN' | 'SIDEWAYS';
}

const COLOR_UP = '#047857';
const COLOR_DOWN = '#BE123C';
const COLOR_SIDEWAYS = '#B45309';
const COLOR_CURRENT_PRICE = '#4338CA';
const COLOR_FORECAST = '#1D4ED8';

export const PriceAndForecastChart: React.FC<{
  candles: CandlePoint[];
  forecasts: ForecastPoint[];
  currentPrice?: number | null;
}> = ({ candles, forecasts, currentPrice }) => {
  const { t } = useI18n();

  if (candles.length < 2) {
    return (
      <div className="h-72 flex items-center justify-center text-sm text-slate-500 border border-slate-200 rounded-lg bg-slate-50">
        {t('chart.waiting')}
      </div>
    );
  }

  const width = 780;
  const height = 300;
  const padL = 70;
  const padR = 56;
  const padT = 20;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const recent = candles.slice(-48);
  const livePrice = currentPrice ?? recent[recent.length - 1].close;

  const allPrices: number[] = [livePrice];
  for (const c of recent) {
    allPrices.push(c.low, c.high);
  }
  for (const f of forecasts) {
    allPrices.push(f.lowerPredictionBound, f.upperPredictionBound, f.predictedPrice);
  }

  const minP = Math.min(...allPrices);
  const maxP = Math.max(...allPrices);
  const span = Math.max(1e-6, maxP - minP);
  const yMin = minP - span * 0.08;
  const yMax = maxP + span * 0.08;

  const totalSlots = recent.length + Math.max(10, forecasts.length);
  const xForIdx = (idx: number) => padL + (idx / Math.max(1, totalSlots - 1)) * plotW;
  const yForPrice = (p: number) => padT + ((yMax - p) / (yMax - yMin)) * plotH;

  const lastIdx = recent.length - 1;
  const lastCandle = recent[lastIdx];
  const slotWidth = plotW / Math.max(1, totalSlots - 1);
  const candleBodyWidth = Math.max(2, Math.min(10, slotWidth * 0.62));

  const sortedF = [...forecasts].sort((a, b) => a.horizon - b.horizon);
  const forecastLine =
    sortedF.length > 0
      ? [
          `M ${xForIdx(lastIdx).toFixed(1)} ${yForPrice(lastCandle.close).toFixed(1)}`,
          ...sortedF.map(
            (f) => `L ${xForIdx(lastIdx + f.horizon).toFixed(1)} ${yForPrice(f.predictedPrice).toFixed(1)}`
          ),
        ].join(' ')
      : '';

  const bandPolygon =
    sortedF.length > 0
      ? [
          `${xForIdx(lastIdx).toFixed(1)},${yForPrice(lastCandle.close).toFixed(1)}`,
          ...sortedF.map(
            (f) =>
              `${xForIdx(lastIdx + f.horizon).toFixed(1)},${yForPrice(f.upperPredictionBound).toFixed(1)}`
          ),
          ...[...sortedF]
            .reverse()
            .map(
              (f) =>
                `${xForIdx(lastIdx + f.horizon).toFixed(1)},${yForPrice(f.lowerPredictionBound).toFixed(1)}`
            ),
        ].join(' ')
      : '';

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((tVal) => yMin + tVal * (yMax - yMin));
  const currentPriceY = yForPrice(livePrice);

  return (
    <div dir="ltr" className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-72 select-none">
        {yTicks.map((tick, idx) => {
          const y = yForPrice(tick);
          return (
            <g key={idx}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E2E8F0" strokeWidth="1" />
              <text
                x={padL - 8}
                y={y + 4}
                textAnchor="end"
                className="fill-slate-500 text-[10px] font-mono tabular-nums"
              >
                {fmtPrice(tick)}
              </text>
            </g>
          );
        })}

        <line
          x1={xForIdx(lastIdx)}
          y1={padT}
          x2={xForIdx(lastIdx)}
          y2={height - padB}
          stroke="#94A3B8"
          strokeDasharray="3 3"
          strokeWidth="1"
        />

        {bandPolygon && <polygon points={bandPolygon} fill={COLOR_FORECAST} fillOpacity="0.10" />}

        {recent.map((c, i) => {
          const x = xForIdx(i);
          const up = c.close >= c.open;
          const color = up ? COLOR_UP : COLOR_DOWN;
          const bodyTop = yForPrice(Math.max(c.open, c.close));
          const bodyBottom = yForPrice(Math.min(c.open, c.close));
          const bodyHeight = Math.max(1, bodyBottom - bodyTop);
          return (
            <g key={c.timestampUtc}>
              <line
                x1={x}
                y1={yForPrice(c.high)}
                x2={x}
                y2={yForPrice(c.low)}
                stroke={color}
                strokeWidth="1.25"
              />
              <rect
                x={x - candleBodyWidth / 2}
                y={bodyTop}
                width={candleBodyWidth}
                height={bodyHeight}
                fill={color}
                rx="1"
              />
            </g>
          );
        })}

        {forecastLine && (
          <path d={forecastLine} fill="none" stroke={COLOR_FORECAST} strokeWidth="2.25" strokeDasharray="5 3" />
        )}
        {sortedF.map((f) => (
          <circle
            key={f.horizon}
            cx={xForIdx(lastIdx + f.horizon)}
            cy={yForPrice(f.predictedPrice)}
            r="3.5"
            fill={
              f.predictedDirection === 'UP'
                ? COLOR_UP
                : f.predictedDirection === 'DOWN'
                  ? COLOR_DOWN
                  : COLOR_SIDEWAYS
            }
            stroke="white"
            strokeWidth="1"
          />
        ))}

        <line
          x1={padL}
          y1={currentPriceY}
          x2={width - padR}
          y2={currentPriceY}
          stroke={COLOR_CURRENT_PRICE}
          strokeWidth="1.5"
          strokeDasharray="6 3"
          opacity="0.85"
        />
        <rect
          x={width - padR + 2}
          y={currentPriceY - 10}
          width={padR - 4}
          height="20"
          rx="4"
          fill={COLOR_CURRENT_PRICE}
        />
        <text
          x={width - padR / 2}
          y={currentPriceY + 4}
          textAnchor="middle"
          className="text-[10px] font-mono font-semibold tabular-nums"
          fill="white"
        >
          {fmtPrice(livePrice)}
        </text>

        <text x={padL} y={height - 8} className="fill-slate-500 text-[10px] font-mono tabular-nums">
          {new Date(recent[0].timestampUtc).toISOString().slice(5, 16)}
        </text>
        <text
          x={xForIdx(lastIdx)}
          y={height - 8}
          textAnchor="middle"
          className="fill-slate-700 text-[10px] font-mono"
        >
          {t('chart.originT')}
        </text>
        <text
          x={xForIdx(lastIdx) + 6}
          y={padT + 12}
          className="font-mono font-semibold text-[10px]"
          fill={COLOR_FORECAST}
        >
          {t('chart.intervalLabel')}
        </text>
      </svg>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-1 mt-2 px-1 text-[11px] font-mono text-slate-600 tabular-nums">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: COLOR_UP }} />
          {t('direction.UP')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: COLOR_DOWN }} />
          {t('direction.DOWN')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm" style={{ background: COLOR_SIDEWAYS }} />
          {t('direction.SIDEWAYS')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-4 h-0.5" style={{ background: COLOR_FORECAST }} />
          {t('chart.intervalLabel')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-4 h-0.5" style={{ background: COLOR_CURRENT_PRICE }} />
          {t('chart.currentPricePrefix')}: {fmtPrice(livePrice)}
        </span>
      </div>
    </div>
  );
};

export const HorizonBarChart: React.FC<{
  rows: Array<{ label: string; championAcc: number; challengerAcc: number }>;
}> = ({ rows }) => {
  const { t } = useI18n();
  const width = 640;
  const height = 210;
  const padL = 42;
  const padR = 16;
  const padT = 16;
  const padB = 30;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const groupW = plotW / Math.max(1, rows.length);

  return (
    <div dir="ltr" className="w-full overflow-x-auto">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-52 select-none">
        {[0, 0.25, 0.5, 0.75, 1].map((v) => {
          const y = padT + (1 - v) * plotH;
          return (
            <g key={v}>
              <line x1={padL} y1={y} x2={width - padR} y2={y} stroke="#E2E8F0" strokeWidth="1" />
              <text x={padL - 6} y={y + 3} textAnchor="end" className="fill-slate-500 text-[10px] font-mono tabular-nums">
                {Math.round(v * 100)}%
              </text>
            </g>
          );
        })}
        {rows.map((r, i) => {
          const x0 = padL + i * groupW + groupW * 0.2;
          const barW = Math.max(6, groupW * 0.26);
          const h1 = Math.max(2, r.championAcc * plotH);
          const h2 = Math.max(2, r.challengerAcc * plotH);
          return (
            <g key={r.label}>
              <rect
                x={x0}
                y={padT + plotH - h1}
                width={barW}
                height={h1}
                fill="#0F172A"
                rx="2"
              />
              <rect
                x={x0 + barW + 3}
                y={padT + plotH - h2}
                width={barW}
                height={h2}
                fill="#1D4ED8"
                rx="2"
              />
              <text
                x={x0 + barW + 1}
                y={height - 10}
                textAnchor="middle"
                className="fill-slate-600 text-[10px] font-mono"
              >
                {r.label}
              </text>
            </g>
          );
        })}
      </svg>
      <div className="flex items-center gap-4 mt-1 px-1 text-[11px] font-mono text-slate-600">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm bg-slate-900" />
          {t('chart.legendChamp')}
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block w-2.5 h-2.5 rounded-sm bg-blue-700" />
          {t('chart.legendChal')}
        </span>
      </div>
    </div>
  );
};
