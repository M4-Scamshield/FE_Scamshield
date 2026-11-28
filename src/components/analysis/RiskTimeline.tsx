import { useEffect, useId, useRef, useState, type KeyboardEvent } from "react";
import { RISK_SAMPLE_STALE_MS, type RiskSample } from "../../hooks/analysis/useAnalysis";

export function formatAnalysisTime(elapsedMs: number) {
  const seconds = Math.floor(elapsedMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

/** 수신 이력은 그대로 두고, 연결 중에는 마지막 점수를 유지하며 시간만 진행한다. */
export function RiskTimeline({ samples, live = false, visible = true, expanded = false }: { samples: RiskSample[]; live?: boolean; visible?: boolean; expanded?: boolean }) {
  const figureRef = useRef<HTMLElement>(null);
  const latest = samples.at(-1);
  const receivedAt = latest?.receivedAt;
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (!live || !visible || receivedAt === undefined) return;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let frame = 0;
    let timer = 0;
    let lastFrame = -Infinity;
    const stop = () => { cancelAnimationFrame(frame); clearTimeout(timer); };
    const tick = (time: number) => {
      const current = Date.now();
      // 통화 UI 전체가 아닌 그래프만 최대 30fps로 갱신한다.
      if (time - lastFrame >= 1000 / 30 || reducedMotion.matches) {
        setNow(current);
        lastFrame = time;
      }
      if (current - receivedAt >= RISK_SAMPLE_STALE_MS) return;
      if (reducedMotion.matches) timer = window.setTimeout(() => tick(performance.now()), 1000);
      else frame = requestAnimationFrame(tick);
    };
    const resume = () => {
      stop();
      lastFrame = -Infinity;
      if (!document.hidden) tick(performance.now());
    };
    resume();
    document.addEventListener("visibilitychange", resume);
    reducedMotion.addEventListener("change", resume);
    return () => {
      stop();
      document.removeEventListener("visibilitychange", resume);
      reducedMotion.removeEventListener("change", resume);
    };
  }, [live, visible, receivedAt]);
  const [plotSize, setPlotSize] = useState({ width: 960, height: 250 });
  useEffect(() => {
    const figure = figureRef.current;
    if (!figure || !expanded) return;
    const observer = new ResizeObserver(() => {
      const bounds = figure.querySelector("svg")?.getBoundingClientRect();
      if (bounds?.width && bounds.height) {
        const width = Math.max(200, bounds.width);
        const height = Math.max(60, bounds.height);
        setPlotSize((previous) => previous.width === width && previous.height === height ? previous : { width, height });
      }
    });
    observer.observe(figure);
    return () => observer.disconnect();
  }, [expanded]);
  const LEFT = expanded ? 38 : 28;
  const RIGHT = expanded ? plotSize.width - 18 : 308;
  const TOP = expanded ? 20 : 12;
  const BOTTOM = expanded ? plotSize.height - 30 : 86;
  const captionId = useId();
  const [selected, setSelected] = useState<number | null>(null);
  const liveElapsed = latest && live
    ? latest.elapsedMs + Math.min(RISK_SAMPLE_STALE_MS, Math.max(0, now - latest.receivedAt))
    : latest?.elapsedMs ?? 0;
  const start = samples.length ? Math.floor(samples[0].elapsedMs / 1000) * 1000 : 0;
  // 10초마다 전체 선이 줄어드는 현상 없이 표시 시각에 맞춰 축을 연속적으로 늘린다.
  const end = Math.max(start + 10000, liveElapsed);
  const x = (sample: RiskSample) => LEFT + (sample.elapsedMs - start) / (end - start) * (RIGHT - LEFT);
  const y = (sample: RiskSample) => BOTTOM - sample.score / 100 * (BOTTOM - TOP);
  const index = selected === null ? samples.length - 1 : Math.min(selected, samples.length - 1);
  const point = samples[index];
  const displayedPoint = point && selected === null ? { ...point, elapsedMs: liveElapsed } : point;
  const segments: RiskSample[][] = [];
  for (const sample of samples) {
    if (segments.at(-1)?.at(-1)?.segment !== sample.segment) segments.push([]);
    segments.at(-1)!.push(sample);
  }
  const keyDown = (event: KeyboardEvent<HTMLElement>) => {
    let next: number;
    if (event.key === "ArrowLeft") next = index - 1;
    else if (event.key === "ArrowRight") next = index + 1;
    else if (event.key === "Home") next = 0;
    else if (event.key === "End") next = samples.length - 1;
    else return;
    event.preventDefault();
    setSelected(Math.max(0, Math.min(samples.length - 1, next)));
  };

  return <figure ref={figureRef} className="risk-timeline" aria-label="시간별 위험도" aria-describedby={captionId}
    tabIndex={samples.length ? 0 : undefined} onKeyDown={keyDown} onBlur={() => setSelected(null)}
    data-testid="risk-timeline" data-samples={samples.length}>
    <div className="risk-timeline-plot">
      <svg viewBox={expanded ? `0 0 ${plotSize.width} ${plotSize.height}` : "0 0 320 110"} preserveAspectRatio="none" aria-hidden="true" onPointerLeave={() => setSelected(null)}
        onPointerMove={(event) => {
          if (!samples.length) return;
          const matrix = event.currentTarget.getScreenCTM();
          if (!matrix) return;
          const pointerX = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()).x;
          let closest = 0;
          for (let i = 1; i < samples.length; i++) if (Math.abs(x(samples[i]) - pointerX) < Math.abs(x(samples[closest]) - pointerX)) closest = i;
          setSelected(closest);
        }}>
        {[0, 50, 100].map((score) => {
          const row = BOTTOM - score / 100 * (BOTTOM - TOP);
          return <g key={score} className="risk-chart-grid"><line x1={LEFT} x2={RIGHT} y1={row} y2={row} /><text x={LEFT - 7} y={row + 3} textAnchor="end">{score}</text></g>;
        })}
        {segments.map((segment, i) => {
          const line = segment.map((sample, j) => `${j === 0 ? `M${x(sample)},${y(sample)}` : `H${x(sample)}V${y(sample)}`}`).join(" ")
            + (i === segments.length - 1 && latest && live ? ` H${x({ ...latest, elapsedMs: liveElapsed })}` : "");
          return <g key={i} data-testid="risk-chart-segment">
            <path className="risk-chart-area" d={`${line} V${BOTTOM} H${x(segment[0])} Z`} />
            <path className="risk-chart-line" d={line} />
          </g>;
        })}
        {[start, (start + end) / 2, end].map((time, i) => <text key={i} className="risk-chart-time" x={LEFT + i * (RIGHT - LEFT) / 2} y={expanded ? plotSize.height - 6 : 105} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}>{formatAnalysisTime(time)}</text>)}
        {displayedPoint && <g>
          <line className="risk-chart-guide" x1={x(displayedPoint)} x2={x(displayedPoint)} y1={TOP} y2={BOTTOM} />
          <circle className="risk-chart-point" cx={x(displayedPoint)} cy={y(displayedPoint)} r="3.5" data-testid="risk-chart-point" data-score={displayedPoint.score} />
        </g>}
      </svg>
      {!samples.length && <p className="risk-chart-empty"><span>분석 결과가 쌓이면 표시돼요</span></p>}
    </div>
    <figcaption id={captionId}><span>{selected === null && live ? "경과 시간 · 최근 점수 유지" : "수신 시각"}</span>{displayedPoint && <span>{formatAnalysisTime(displayedPoint.elapsedMs)} · {displayedPoint.score}점</span>}</figcaption>
  </figure>;
}
