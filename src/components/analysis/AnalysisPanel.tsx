import { useState, type FormEvent, type ReactNode } from "react";
import type { AnalysisAlert, TacticFinding, TranscriptLine, useAnalysis } from "../../hooks/analysis/useAnalysis";
import { MicIcon, PeopleIcon, ShieldIcon } from "../common/icons";
import { EvidenceList } from "./EvidenceList";
import { RiskTimeline, type TimelineEvent } from "./RiskTimeline";
import "./LiveAnalysis.css";
import { isResult, jobStatus } from "../../hooks/analysis/analysisState";

const receiptTimeFormat = new Intl.DateTimeFormat("ko-KR", { hour: "numeric", minute: "2-digit" });
const eventTimeFormat = new Intl.DateTimeFormat("ko-KR", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

/** Agent 상태 F1~F6. 화면에는 감지 전에도 모든 수법을 나열한다. */
const TACTICS = [
  { code: "F1", name: "자산 넘기기", hint: "송금·이체·현금 전달 요구" },
  { code: "F2", name: "정보 캐기", hint: "인증번호·계좌·신분 정보 요구" },
  { code: "F3", name: "통화 밖 이동", hint: "앱 설치·링크 접속·장소 이동 유도" },
  { code: "F4", name: "공포·미끼", hint: "처벌 위협·시간 압박·고수익 미끼" },
  { code: "F5", name: "고립·의심 차단", hint: "비밀 유지·주변 확인 차단" },
  { code: "F6", name: "권위·절차 연출", hint: "수사기관·금융기관 사칭" },
];
const EVENT_LABEL: Record<TimelineEvent["level"], string> = { danger: "위험", caution: "주의" };

/** 통화 세션을 유지한 채 표시하는 실시간 분석 화면. */
/** AI 는 화자를 참가자 id(p1, p2 …)로 본다 → 근거 속 id 를 참가자 이름으로 바꿔 보여 준다 */
function withName(reason: string, names: Map<string, string>) {
  return reason.replace(/\[?\b(p\d+)\b\]?/g, (whole, id: string) => names.get(id) ?? whole);
}

export function AnalysisPanel({
  analysis,
  names,
  onSelectSpeaker,
  onRevealTranscript,
  view,
  visible,
  transcript,
  callTime,
  participants,
}: {
  analysis: ReturnType<typeof useAnalysis>;
  names: Map<string, string>;
  onSelectSpeaker: (trackId: string) => void;
  onRevealTranscript: () => void;
  view: "risk" | "findings";
  visible: boolean;
  transcript: ReactNode;
  callTime: string | null;
  participants: { count: number; max: number };
}) {
  const { status, error, alert, warnings, action, judged, lines, riskHistory, reply } = analysis;
  const on = status === "on" || status === "starting";
  // JEV 가 의심했지만 Gemini 가 다시 보고 피싱이 아니라고 함: 경고 없이(OBSERVE) 근거만 있다
  const falsePositive = judged.action === "OBSERVE" && !!judged.reason;
  const score = alert?.score ?? judged.score;
  const measured = on && score !== null;
  const gaugeScore = measured ? Math.min(100, Math.max(0, score)) : 0;
  const alertScore = Math.min(100, Math.max(0, alert?.score ?? 0));
  const current = analysis.progress.current;
  const currentStatus = current ? jobStatus(current) : null;
  const riskBand = alert?.level === "WARN" ? "danger" : alert || (measured && score >= 40) ? "caution" : measured ? "safe" : "idle";
  const disconnected = analysis.streamDown || analysis.stateDown || Object.values(analysis.tracks).some((track) => track === "retrying" || track === "stopped" || track === "rejected");
  const resultState = alert && on ? riskBand : !on || disconnected ? "pending" : currentStatus === "failed" ? "failed" : !measured || currentStatus !== "completed" ? "pending" : riskBand;
  const resultText = resultState === "danger" ? "위험이 감지됐어요" : resultState === "caution" ? "주의가 필요해요" : !on ? "분석이 꺼져 있어요" : disconnected ? "분석 연결 확인 중" : currentStatus === "failed" ? "분석 실패" : resultState === "pending" ? "통화를 분석하고 있어요" : "안전해요";
  const hasFindings = !!alert || (status === "on" && falsePositive) || !!action;
  const alertReason = alert?.reason || (judged.action === "WARN" ? judged.reason : null);
  const previousWarnings = warnings.filter((warning) => warning.eventSeq !== alert?.eventSeq).reverse();
  const findings = [...(alert?.findings ?? [])].reverse();
  const firstSeen = new Map<string, number | undefined>();
  for (const w of warnings) for (const f of w.findings ?? []) if (!firstSeen.has(f.code)) firstSeen.set(f.code, w.receivedAt);
  const previousCodes = new Set((warnings.at(-2)?.findings ?? []).map((f) => f.code));
  const freshCodes = new Set(warnings.length > 1 ? findings.map((f) => f.code).filter((code) => !previousCodes.has(code)) : []);
  // 직접 펼치거나 접은 것만 기억한다. 손대지 않은 카드는 가장 최근 수법만 펼친다
  const [openTactics, setOpenTactics] = useState<Record<string, boolean>>({});
  const showEvidence = (seqs: number[]) => {
    if (seqs.length === 0) return;
    showLines(seqs, onRevealTranscript);
    const line = lines.find((line) => line.seq === seqs[0]);
    if (line) onSelectSpeaker(line.trackId);
  };
  const progressNotice = on && <div className="analysis-progress" data-status={currentStatus ?? "waiting"} data-testid="analysis-progress" role="status">
    <strong>{currentStatus === "failed" ? "분석 실패" : currentStatus === "completed" ? "분석 결과" : currentStatus === "analyzing" ? "분석 중" : "분석 대기 중"}</strong>
    {current && !isResult(current) && (current.progress.attempt ?? 1) > 1 && <span>재시도 {current.progress.attempt}/4</span>}
    {currentStatus === "failed" && <p>현재 구간의 분석을 완료하지 못했어요.{alert ? " 이전 위험 경고는 계속 유지됩니다." : " 위험 여부를 확인할 수 없어요."}</p>}
    {currentStatus === "analyzing" && alert && <p>새 구간을 분석하고 있어요. 이전 위험 경고는 계속 유지됩니다.</p>}
    {disconnected && <p data-testid="analysis-connection">분석 서버 연결 확인 중 · 마지막으로 확인한 상태입니다.</p>}
  </div>;
  // 수법은 처음 감지된 경고 기준으로 남긴다. 40점 수법(돈·정보·이동 요구)은 위험, 나머지는 주의다.
  const detected = new Map<string, TacticFinding>();
  const events: TimelineEvent[] = [];
  for (const w of warnings) {
    const fresh = (w.findings ?? []).filter((f) => !detected.has(f.code));
    for (const f of fresh) {
      detected.set(f.code, f);
      const said = lines.find((line) => line.seq === f.evidenceSeqs[0])?.text;
      events.push({ key: `${w.eventSeq}-${f.code}`, level: tacticLevel(f), at: w.receivedAt, text: said ? `“${said}”` : withName(f.reason ?? f.name, names), tag: f.name });
    }
    if (!w.findings?.length) events.push({ key: `${w.eventSeq}`, level: w.level === "WARN" ? "danger" : "caution", at: w.receivedAt, text: withName(w.reason || w.message || "위험 정황이 감지됐어요.", names), tag: "위험 감지" });
  }
  const speechCount = lines.filter((line) => line.kind === "SPEECH").length;
  const riskSection = (
    <div id="live-analysis-risk" className="risk-section" hidden={view !== "risk"} role="tabpanel" aria-labelledby="live-tab-risk" tabIndex={0}>
      {view === "risk" && progressNotice}
      <div className="risk-summary risk-overview" data-risk={riskBand} data-measured={measured}>
        <section className="risk-card risk-current" aria-label="현재 통화 위험도">
          <p className="risk-monitor" data-live={status === "on" && !disconnected}>실시간 모니터링</p>
          <div className="analysis-verdict" data-state={resultState} data-testid="analysis-verdict" role="status">
            <svg className="verdict-wave" viewBox="0 0 600 120" preserveAspectRatio="none" fill="none" aria-hidden="true">
              {Array.from({ length: 9 }, (_, i) => <path key={i} d={`M0 60 C70 ${5 + i * 6}, 100 ${5 + i * 6}, 170 60 S270 ${115 - i * 6}, 330 60 S440 ${5 + i * 6}, 500 60 S560 ${90 - i * 3}, 600 60`} />)}
            </svg>
            <div className="verdict-ring">
              <svg viewBox="0 0 200 200" fill="none" aria-hidden="true"><circle className="verdict-ring-track" cx="100" cy="100" r="90" /><circle className="verdict-ring-fill" cx="100" cy="100" r="90" pathLength="100" style={{ strokeDashoffset: 100 - gaugeScore, opacity: gaugeScore === 0 ? 0 : undefined }} /></svg>
              <div className="verdict-copy">
                {resultState === "danger" || resultState === "caution" ? <AlertIcon /> : <ShieldIcon />}
                <span>실시간 위험도</span>
                <strong className="verdict-score" role={measured ? "meter" : undefined} aria-label="통화 위험도" aria-valuemin={measured ? 0 : undefined} aria-valuemax={measured ? 100 : undefined} aria-valuenow={measured ? score : undefined}>{measured ? <>{score}<small>%</small></> : "--"}</strong>
              </div>
            </div>
            <strong className="verdict-badge">{resultText}</strong>
          </div>
          <dl className="risk-stats">
            <div><MicIcon /><dt>통화 시간</dt><dd>{callTime ?? "--:--"}</dd></div>
            <div><PeopleIcon /><dt>참가자</dt><dd>{participants.count} / {participants.max}</dd></div>
            <div><BarsIcon /><dt>분석 발화 수</dt><dd>{speechCount}건</dd></div>
          </dl>
        </section>
        <section className="risk-card risk-trend" aria-label="실시간 위험도 추이">
          <div className="risk-card-head">
            <h3>실시간 위험도 추이</h3>
            {measured && <span className="risk-now">현재 위험도 {score}%</span>}
          </div>
          <RiskTimeline samples={riskHistory} live={status === "on" && analysis.riskLive && !disconnected} visible={visible && view === "risk"} expanded
            events={events} renderEvents={(marked) => <ol className="risk-events" data-testid="risk-events">
              {marked.map((event) => <li key={event.key} data-level={event.level}>
                <time>{eventTimeFormat.format(event.at)}</time>
                <span className="risk-pill"><TacticStatusIcon level={event.level} />{EVENT_LABEL[event.level]}</span>
                <p title={event.text}>{event.text}</p>
                <span className="risk-event-tag">{event.tag}</span>
              </li>)}
            </ol>} />
        </section>
        <section className="risk-card risk-tactics" aria-label="위험 탐지 항목">
          <h3>위험 탐지 항목</h3>
          <ul data-testid="risk-tactics">
            {TACTICS.map((tactic) => {
              const finding = detected.get(tactic.code);
              const level = finding ? tacticLevel(finding) : measured ? "safe" : "idle";
              return <li key={tactic.code} data-level={level} data-testid={`risk-tactic-${tactic.code}`}>
                <TacticStatusIcon level={level} />
                <strong>{tactic.name}</strong>
                <span className="risk-pill">{level === "danger" ? "탐지" : level === "caution" ? "주의" : level === "safe" ? "미탐지" : "대기"}</span>
                <p title={finding?.reason ? withName(finding.reason, names) : undefined}>{finding?.reason ? withName(finding.reason, names) : tactic.hint}</p>
              </li>;
            })}
          </ul>
        </section>
      </div>
    </div>
  );

  return (
    <section className="guard live-analysis" data-level={alert?.level ?? "none"} data-testid="analysis" data-view={view} aria-labelledby="call-brand-title">
      {riskSection}
      {error && <p className="error" role="alert">{error}</p>}

      <div id="live-analysis-details" className="live-analysis-details" hidden={view !== "findings"} role="tabpanel" aria-labelledby="live-tab-findings" tabIndex={0}>
      <section id="analysis-findings" className="guard-page guard-findings" aria-label="AI 실시간 분석 결과" tabIndex={0}>
        <div className="live-detail-heading"><h3>AI 분석 결과</h3></div>
        {view === "findings" && progressNotice}
        {!hasFindings && currentStatus !== "failed" && <p className="analysis-empty" role="status">{!on ? "실시간 보호를 켜면 분석 결과가 표시됩니다." : disconnected ? "분석 연결을 확인하고 있어요." : resultState === "safe" ? "현재까지 감지된 위험이 없습니다." : "분석 결과를 기다리고 있어요."}</p>}

        {status === "on" && !alert && falsePositive && (
          <div className="why" data-kind="recheck" data-testid="analysis-recheck">
            <p className="why-title">의심 정황이 있었지만 AI가 다시 확인했어요</p>
            <p className="why-text">{withName(judged.reason ?? "", names)}</p>
          </div>
        )}

        {alert && (
          <div className="analysis-risk-alert" role="alert" data-testid="analysis-alert">
            <div className="analysis-risk-heading">
              <strong>{alert.level === "WARN" ? "사기 위험이 높아요" : "의심스러운 통화예요"}</strong>
              <span className="analysis-risk-score">{alertScore}<small> / 100</small></span>
            </div>
            <div className="analysis-risk-meter" role="meter" aria-label="AI 분석 위험도" aria-valuemin={0} aria-valuemax={100} aria-valuenow={alertScore} aria-valuetext={`100점 만점 중 ${alertScore}점`}>
              <div className="analysis-risk-meter-fill" style={{ transform: `scaleX(${alertScore / 100})` }} />
            </div>
          </div>
        )}

        {alert && findings.length > 0 && (
          <div className="why tactics" data-testid="analysis-reason">
            <div className="why-heading">
              <h3 className="why-title">위험 수법 {findings.length}개</h3>
            </div>
            <ResultTime receivedAt={alert.receivedAt} latest />
            <ul className="tactic-list" data-testid="analysis-tactics">
              {findings.map((f) => (
                <TacticItem
                  key={f.code} finding={f} names={names} lines={lines}
                  open={openTactics[f.code] ?? f.code === findings[0].code}
                  fresh={freshCodes.has(f.code)}
                  seenAt={firstSeen.get(f.code)}
                  onToggle={() => setOpenTactics((prev) => ({ ...prev, [f.code]: !(prev[f.code] ?? f.code === findings[0].code) }))}
                  onShowEvidence={(seq) => showEvidence([seq])}
                  onShowContext={(seq) => showLines([seq], onRevealTranscript, "context-flash")}
                />
              ))}
            </ul>
          </div>
        )}

        {alert && findings.length === 0 && <ReasonCard warning={alert} reason={alertReason} names={names} lines={lines} onSelectSpeaker={onSelectSpeaker} onRevealTranscript={onRevealTranscript} latest />}

        {hasFindings && <section className="analysis-response" data-testid="analysis-response" aria-label="대응 방안">
          <h3 className="why-title">대응 방안</h3>
        {alert?.message && alert.message !== action?.message && (
          <p className="action-msg">{alert.message}</p>
        )}


        {action && <ActionCard key={action.eventSeq} action={action} onReply={reply} />}
        {!alert?.message && !action && <p className="guard-note">추가 대응 안내가 있으면 여기에 표시됩니다.</p>}
        </section>}

        {previousWarnings.length > 0 && <section className="reason-history" aria-label="이전 판단 근거">
          <h3 className="why-title">이전 판단 근거 <span>{previousWarnings.length}건</span></h3>
          <ol className="reason-history-list">
            {previousWarnings.map((warning) => <li key={warning.eventSeq}>
              <ReasonCard warning={warning} reason={warning.reason} names={names} lines={lines} onSelectSpeaker={onSelectSpeaker} onRevealTranscript={onRevealTranscript} />
            </li>)}
          </ol>
        </section>}

      </section>
      {transcript}
      </div>
    </section>
  );
}

function tacticLevel(finding: TacticFinding): "danger" | "caution" {
  return finding.points >= 40 ? "danger" : "caution";
}

function AlertIcon() {
  return <svg className="shield" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M10.3 3.9 2.4 18a2 2 0 0 0 1.7 3h15.8a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0z" /><path d="M12 9v4M12 17h.01" /></svg>;
}

function BarsIcon() {
  return <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M5 20v-6M10 20V9M15 20v-9M20 20V4" /></svg>;
}

/** 위험·주의는 느낌표, 미탐지는 체크, 정보·대기는 점 */
function TacticStatusIcon({ level }: { level: string }) {
  return <svg className="risk-status-icon" viewBox="0 0 20 20" aria-hidden="true">
    <circle cx="10" cy="10" r="9" />
    {level === "danger" || level === "caution" ? <path d="M10 5.5v5.5M10 14.2v.3" /> : level === "safe" ? <path d="m6 10.2 2.7 2.6L14 7.6" /> : <path d="M10 9v5M10 6.2v.3" />}
  </svg>;
}

function ReasonCard({ warning, reason, names, lines, onSelectSpeaker, onRevealTranscript, latest = false }: {
  warning: AnalysisAlert;
  reason: string | null | undefined;
  names: Map<string, string>;
  lines: TranscriptLine[];
  onSelectSpeaker: (trackId: string) => void;
  onRevealTranscript: () => void;
  latest?: boolean;
}) {
  const evidenceSeqs = warning.evidenceSeqs ?? [...new Set((warning.findings ?? []).flatMap((finding) => finding.evidenceSeqs))];
  const summary = reason || (warning.findings ?? []).filter((finding) => finding.reason).map((finding) => `${finding.name}: ${finding.reason}`).join("\n");
  return <article className="why" data-latest={latest || undefined} data-testid={latest ? "analysis-reason" : "analysis-history-reason"}>
    <div className="why-heading">
      <p className="why-title">{latest ? "AI 판단 근거" : `${warning.level === "WARN" ? "위험 감지" : "주의 감지"} · 위험도 ${warning.score}`}</p>
    </div>
    <ResultTime receivedAt={warning.receivedAt} latest={latest} />
    <p className="why-text">{summary ? withName(summary, names) : "상세 판단 근거를 기다리고 있어요."}</p>
    <EvidenceList seqs={evidenceSeqs} lines={lines} names={names} onSelect={(seq) => {
      showLines([seq], onRevealTranscript);
      const line = lines.find((line) => line.seq === seq);
      if (line) onSelectSpeaker(line.trackId);
    }} />
    <EvidenceList kind="context" seqs={warning.contextSeqs ?? [...new Set((warning.findings ?? []).flatMap((finding) => finding.contextSeqs ?? []))]} lines={lines} names={names} onSelect={(seq) => showLines([seq], onRevealTranscript, "context-flash")} />
  </article>;
}

function ResultTime({ receivedAt, latest = false }: { receivedAt: number; latest?: boolean }) {
  const received = new Date(receivedAt);
  return <div className="reason-received">
    {latest && <span className="reason-latest">최신</span>}
    <time dateTime={received.toISOString()} title={`분석 결과: ${received.toLocaleString("ko-KR")}`}>{receiptTimeFormat.format(received)}</time>
    <span>분석 결과</span>
  </div>;
}

/** 대화 기록에서 첫 근거 발화로 스크롤하고, 근거 발화를 모두 잠깐 깜빡인다 */
function showLines(seqs: number[], onRevealTranscript: () => void, highlight = "flash") {
  // 필터에 가려진 발화도 근거 버튼에서 즉시 찾을 수 있게 전체 보기를 먼저 복원한다.
  onRevealTranscript();
  const els = seqs.map((seq) => document.getElementById(`line-${seq}`)).filter((el): el is HTMLElement => !!el);
  if (els.length === 0) return;
  for (const el of document.querySelectorAll(".transcript-lines .flash, .transcript-lines .context-flash")) el.classList.remove("flash", "context-flash");
  els[0].scrollIntoView({ block: "center", behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  for (const el of els) {
    el.classList.remove(highlight);
    void el.offsetWidth;
    el.classList.add(highlight);
  }
}

/** 위험 수법 한 줄. 누르면 판단 근거·대응 안내·근거가 된 말 버튼이 펼쳐진다 */
function TacticItem({
  finding,
  names,
  lines,
  open,
  fresh,
  seenAt,
  onToggle,
  onShowEvidence,
  onShowContext,
}: {
  finding: TacticFinding;
  names: Map<string, string>;
  lines: TranscriptLine[];
  open: boolean;
  fresh: boolean;
  seenAt?: number;
  onToggle: () => void;
  onShowEvidence: (seq: number) => void;
  onShowContext: (seq: number) => void;
}) {
  const bodyId = `tactic-${finding.code}`;
  // 점수 몫으로 무게를 나눈다: 40 = 돈·정보·이동 요구, 25 = 고립, 10 = 분위기 조성
  const weight = finding.points >= 40 ? "high" : finding.points >= 20 ? "mid" : "low";
  return (
    <li className="tactic" data-open={open || undefined} data-weight={weight} data-testid={`tactic-${finding.code}`}>
      <button type="button" className="tactic-head" aria-expanded={open} aria-controls={bodyId} onClick={onToggle}>
        <span className="tactic-name">{finding.name}{fresh && <em className="tactic-new">새로 감지</em>}</span>
        <span className="tactic-points" aria-label={`위험도에 ${finding.points}점 더함`}>+{finding.points}</span>
        <span className="tactic-share" aria-hidden="true"><i style={{ width: `${Math.min(100, finding.points)}%` }} /></span>
        <TacticChevron />
      </button>
      <div className="tactic-body" id={bodyId} hidden={!open}>
        <div className="tactic-body-inner">
          {seenAt !== undefined && <ResultTime receivedAt={seenAt} />}
          <p className="tactic-reason">{finding.reason ? withName(finding.reason, names) : "판단 근거가 아직 없어요."}</p>
          {finding.message && <p className="tactic-advice"><span>대응</span>{withName(finding.message, names)}</p>}
          <EvidenceList seqs={finding.evidenceSeqs} lines={lines} names={names} onSelect={onShowEvidence} />
          <EvidenceList kind="context" seqs={finding.contextSeqs ?? []} lines={lines} names={names} onSelect={(seq) => onShowContext(seq)} />
        </div>
      </div>
    </li>
  );
}

function TacticChevron() {
  return <svg className="tactic-chevron" viewBox="0 0 16 16" fill="none" aria-hidden="true"><path d="m4 6 4 4 4-4" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" /></svg>;
}

function ActionCard({
  action,
  onReply,
}: {
  action: NonNullable<ReturnType<typeof useAnalysis>["action"]>;
  onReply: ReturnType<typeof useAnalysis>["reply"];
}) {
  const [value, setValue] = useState("");
  const [sent, setSent] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const v = value.trim();
    if (!v) return;
    await onReply(/^https?:\/\//i.test(v) ? "LINK" : "TEXT", v);
    setSent(true);
    setValue("");
  };

  return (
    <div className="action" data-testid="analysis-action">
      <p>{action.message}</p>
      {action.action === "ACQUIRE" &&
        (sent ? (
          <p className="guard-note">보냈어요. 확인 결과를 기다리는 중…</p>
        ) : (
          <form onSubmit={submit}>
            <input
              value={value}
              onChange={(e) => setValue(e.target.value)}
              placeholder="상대가 알려 준 기관명·번호·링크"
              aria-label="상대가 알려 준 정보"
            />
            <button className="primary" type="submit">
              확인 요청
            </button>
          </form>
        ))}
    </div>
  );
}
