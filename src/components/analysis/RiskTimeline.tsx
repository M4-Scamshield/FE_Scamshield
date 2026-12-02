import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent, type ReactNode } from "react";
import { RISK_SAMPLE_STALE_MS, type RiskSample } from "../../hooks/analysis/useAnalysis";

export function formatAnalysisTime(elapsedMs: number) {
  const seconds = Math.floor(elapsedMs / 1000);
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

// 점수가 바뀌면 이전 값에서 새 값까지 이 시간 동안 사선으로 잇고, 다 바뀐 지점에 표시점을 찍는다.
const RAMP_MS = 3000;
type Vertex = { elapsedMs: number; score: number };

function scoreAt(vertices: Vertex[], elapsedMs: number) {
  const i = vertices.findIndex((vertex) => vertex.elapsedMs >= elapsedMs);
  if (i < 0) return vertices.at(-1)!.score;
  if (i === 0 || vertices[i].elapsedMs === vertices[i - 1].elapsedMs) return vertices[i].score;
  const [a, b] = [vertices[i - 1], vertices[i]];
  return a.score + (b.score - a.score) * (elapsedMs - a.elapsedMs) / (b.elapsedMs - a.elapsedMs);
}

// 사선 도중 점수가 다시 바뀌면 그 위치에서 꺾어 새 점수로 향한다.
function rampVertices(segment: RiskSample[]) {
  const vertices: Vertex[] = [{ elapsedMs: segment[0].elapsedMs, score: segment[0].score }];
  for (const sample of segment.slice(1)) {
    const last = vertices.at(-1)!;
    if (sample.score === last.score) continue;
    const bend = { elapsedMs: sample.elapsedMs, score: scoreAt(vertices, sample.elapsedMs) };
    if (sample.elapsedMs < last.elapsedMs) vertices[vertices.length - 1] = bend;
    else vertices.push(bend);
    vertices.push({ elapsedMs: sample.elapsedMs + RAMP_MS, score: sample.score });
  }
  return vertices;
}

export type TimelineEvent = { key: string; level: "danger" | "caution"; at: number; text: string; tag: string };

/** 수신 이력은 그대로 두고, 연결 중에는 마지막 점수를 유지하며 시간만 진행한다. 점수 변화는 RAMP_MS 동안 사선으로 그린다.
 *  events는 수신 시각의 표본에 표시점으로 찍고, 선택한 표시점의 이벤트를 renderEvents로 표시점 옆 팝업에 그린다. */
export function RiskTimeline({ samples, live = false, visible = true, expanded = false, events = [], renderEvents }: {
  samples: RiskSample[]; live?: boolean; visible?: boolean; expanded?: boolean;
  events?: TimelineEvent[]; renderEvents?: (events: TimelineEvent[]) => ReactNode;
}) {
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
      // 탭 전환 애니메이션의 scale이 섞이지 않도록 transform 전 레이아웃 크기를 쓴다.
      const svg = figure.querySelector("svg");
      const bounds = svg && { width: svg.clientWidth, height: svg.clientHeight };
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
  const groups: RiskSample[][] = [];
  for (const sample of samples) {
    if (groups.at(-1)?.at(-1)?.segment !== sample.segment) groups.push([]);
    groups.at(-1)!.push(sample);
  }
  // 이전 구간은 다음 구간 시작에서, 연결 중인 마지막 구간은 현재 표시 시각에서 자른다.
  const segments = groups.map((group, i) => {
    const vertices = rampVertices(group);
    const next = groups[i + 1]?.[0].elapsedMs;
    const last = vertices.at(-1)!.elapsedMs;
    const limit = next !== undefined ? Math.min(last, next) : live ? liveElapsed : last;
    const drawn = [...vertices.filter((vertex) => vertex.elapsedMs < limit), { elapsedMs: limit, score: scoreAt(vertices, limit) }];
    const pending = live && next === undefined;
    // 표본은 사선이 끝난 지점에 놓는다. 구간의 첫 표본은 시작점 그대로다.
    const positions = group.map((sample, j) => {
      const settle = j === 0 ? sample.elapsedMs : sample.elapsedMs + RAMP_MS;
      const elapsedMs = Math.min(settle, limit);
      return { elapsedMs, score: scoreAt(vertices, elapsedMs), pending: pending && settle > limit };
    });
    return { drawn, positions };
  });
  const positions = segments.flatMap((segment) => segment.positions);
  const start = samples.length ? Math.floor(samples[0].elapsedMs / 1000) * 1000 : 0;
  // 10초마다 전체 선이 줄어드는 현상 없이 표시 시각에 맞춰 축을 연속적으로 늘린다.
  const end = Math.max(start + 10000, segments.at(-1)?.drawn.at(-1)!.elapsedMs ?? 0);
  const x = (elapsedMs: number) => LEFT + (elapsedMs - start) / (end - start) * (RIGHT - LEFT);
  const y = (score: number) => BOTTOM - score / 100 * (BOTTOM - TOP);
  const index = selected === null ? samples.length - 1 : Math.min(selected, samples.length - 1);
  const point = samples[index];
  const displayedPoint = point && selected === null ? { ...point, elapsedMs: liveElapsed } : point;
  const plotted = point && (selected === null && live ? segments.at(-1)!.drawn.at(-1)! : positions[index]);
  // 경고는 수신 시각과 같은 표본을 남기므로, 그 뒤 첫 표본(위험도가 바뀐 지점)에 묶는다. 사선이 끝난 뒤 표시한다.
  const markers = new Map<number, TimelineEvent[]>();
  for (const event of events) {
    const at = samples.findIndex((sample) => sample.receivedAt >= event.at);
    const i = at < 0 ? samples.length - 1 : at;
    if (i >= 0 && !positions[i].pending) markers.set(i, [...markers.get(i) ?? [], event]);
  }
  const activeEvents = selected === null ? null : markers.get(index) ?? null;
  // 팝업은 표시점 위에 띄우고, 위쪽이 좁으면 아래로, 좌우 끝에서는 안쪽으로 붙인다.
  const popup = activeEvents && renderEvents && {
    left: x(positions[index].elapsedMs), top: y(positions[index].score),
    x: x(positions[index].elapsedMs) < LEFT + 180 ? "start" : x(positions[index].elapsedMs) > RIGHT - 180 ? "end" : "center",
    y: y(positions[index].score) - TOP < Math.min(110, (BOTTOM - TOP) / 2) ? "below" : "above",
  };
  const pick = (event: PointerEvent<SVGSVGElement>) => {
    if (!samples.length) return;
    const matrix = event.currentTarget.getScreenCTM();
    if (!matrix) return;
    const pointerX = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse()).x;
    const distance = (i: number) => Math.abs(x(positions[i].elapsedMs) - pointerX);
    let closest = 0;
    for (let i = 1; i < samples.length; i++) if (distance(i) < distance(closest)) closest = i;
    // 표시점 근처에서는 가장 가까운 표시점에 붙여 이벤트를 쉽게 고르게 한다.
    for (const i of markers.keys()) if (distance(i) <= 16 && (!markers.has(closest) || distance(i) < distance(closest))) closest = i;
    setSelected(closest);
  };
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
      <svg viewBox={expanded ? `0 0 ${plotSize.width} ${plotSize.height}` : "0 0 320 110"} preserveAspectRatio="none" aria-hidden="true" 
        // 터치는 손을 떼면 leave가 오므로 선택을 유지한다.
        onPointerLeave={(event) => { if (event.pointerType === "mouse") setSelected(null); }}
        onPointerMove={pick} onPointerDown={pick}>
        {(expanded ? [0, 25, 50, 75, 100] : [0, 50, 100]).map((score) => {
          const row = BOTTOM - score / 100 * (BOTTOM - TOP);
          return <g key={score} className="risk-chart-grid"><line x1={LEFT} x2={RIGHT} y1={row} y2={row} /><text x={LEFT - 7} y={row + 3} textAnchor="end">{score}</text></g>;
        })}
        {segments.map(({ drawn }, i) => {
          const line = drawn.map((vertex, j) => `${j === 0 ? "M" : "L"}${x(vertex.elapsedMs)},${y(vertex.score)}`).join(" ");
          return <g key={i} data-testid="risk-chart-segment">
            <path className="risk-chart-area" d={`${line} V${BOTTOM} H${x(drawn[0].elapsedMs)} Z`} />
            <path className="risk-chart-line" d={line} />
          </g>;
        })}
        {[start, (start + end) / 2, end].map((time, i) => <text key={i} className="risk-chart-time" x={LEFT + i * (RIGHT - LEFT) / 2} y={expanded ? plotSize.height - 6 : 105} textAnchor={i === 0 ? "start" : i === 2 ? "end" : "middle"}>{formatAnalysisTime(time)}</text>)}
        {[...markers].map(([i, marked]) => <circle key={i} className="risk-chart-marker" cx={x(positions[i].elapsedMs)} cy={y(positions[i].score)} r={i === index && selected !== null ? 7 : 5}
          data-level={marked.some((event) => event.level === "danger") ? "danger" : "caution"} data-testid="risk-chart-marker" />)}
        {displayedPoint && <g>
          <line className="risk-chart-guide" x1={x(plotted.elapsedMs)} x2={x(plotted.elapsedMs)} y1={TOP} y2={BOTTOM} />
          <circle className="risk-chart-point" cx={x(plotted.elapsedMs)} cy={y(plotted.score)} r="3.5" data-testid="risk-chart-point" data-score={displayedPoint.score} />
        </g>}
      </svg>
      {popup && <div className="risk-marker-popup" style={{ left: popup.left, top: popup.top }} data-x={popup.x} data-y={popup.y}>{renderEvents!(activeEvents!)}</div>}
      {!samples.length && <p className="risk-chart-empty"><span>분석 결과가 쌓이면 표시돼요</span></p>}
    </div>
    <figcaption id={captionId}><span>{selected === null && live ? "경과 시간 · 최근 점수 유지" : "수신 시각"}</span>{displayedPoint && <span>{formatAnalysisTime(displayedPoint.elapsedMs)} · {displayedPoint.score}점</span>}</figcaption>
  </figure>;
}
