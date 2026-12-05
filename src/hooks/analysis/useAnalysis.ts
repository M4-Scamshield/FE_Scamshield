import { useCallback, useEffect, useRef, useState } from "react";
import {
  analysisEventsUrl,
  createAnalysisCall,
  getAnalysisState,
  sendAnalysisInput,
  type AnalysisCall,
  type InputType,
  type AnalysisFinding,
} from "../../api/analysis/analysisApi";
import { EMPTY_PROGRESS, isResult, receiveAnalysis, type JobEvent } from "./analysisState";
import { PcmUploader, type UploaderState } from "../../services/analysis/PcmUploader";
import type { JoinedInfo } from "../../services/webrtc/MeshClient";
import type { AnalysisState } from "../../api/analysis/analysisApi";
import type { ChatMessage } from "../../types/chat";
import { useChatUrlAnalysis } from "./useChatUrlAnalysis";

/** 가장 최근에 서버가 채택한 위험 판단. 작업 진행 상태와 별도로 보관한다. */
export interface Judged {
  analyzedTo: number;
  score: number | null;
  action: AnalysisState["action"];
  reason: string | null;
}

const NOT_JUDGED: Judged = { analyzedTo: 0, score: null, action: null, reason: null };

/** 현재 브라우저에서 점수를 수신한 시각. 서버의 판단 시각이나 과거 이력은 아니다. */
export interface RiskSample {
  receivedAt: number;
  elapsedMs: number;
  score: number;
  segment: number;
}

const RISK_HISTORY_LIMIT = 1200;
// 조회가 오래 멈추면 마지막 점수를 무기한 실시간 값처럼 이어 그리지 않는다.
export const RISK_SAMPLE_STALE_MS = 4500;
const CONNECTION_RECOVERY_MS = 3000;

/**
 * AI 가 위험으로 판정한 사기 수법 하나 (예: F1 자산 넘기기).
 * 수법마다 판정 근거·대응 안내·근거가 된 발화가 따로 있다. 서버는 먼저 잡힌 순서로 보낸다
 */
export interface TacticFinding {
  code: string;
  name: string;
  /** 이 수법이 위험도에 더한 점수 */
  points: number;
  reason?: string | null;
  message?: string | null;
  evidenceSeqs: number[];
  contextSeqs?: number[];
}

/** 위험도 알림. 통화 동안 올라가기만 한다 (SUSPECT → WARN) */
export interface AnalysisAlert {
  eventSeq: number;
  /** 브라우저에서 이 경고를 처음 수신한 시각 (밀리초). 서버 판단 시각과는 다르다. */
  receivedAt: number;
  level: "SUSPECT" | "WARN";
  score: number;
  message?: string;
  /** AI(Gemini)가 쓴 판단 근거 요약 */
  reason?: string | null;
  /** 이 경고의 근거가 된 발화 seq. 전사 화면에서 강조한다 */
  evidenceSeqs?: number[];
  contextSeqs?: number[];
  /** 지금까지 위험으로 판정된 수법 전부. 예전 서버는 보내지 않는다 */
  findings?: TacticFinding[];
}

/**
 * 전사 한 줄. 서버가 접수한 순서(seq) = 에이전트가 판단한 순서로 온다.
 * SPEECH = 화자(trackId)의 확정 발화, INPUT = 사용자가 입력한 링크·문자 (trackId "USER")
 */
export interface TranscriptLine {
  eventSeq: number;
  seq: number;
  kind: "SPEECH" | "INPUT";
  trackId: string;
  text: string;
  inputType?: string | null;
}

/** AI 안내. ACQUIRE = 정보를 받아 달라, VERIFY = 받은 정보를 확인 중 */
export interface AnalysisAction {
  eventSeq: number;
  action: "ACQUIRE" | "VERIFY";
  message: string;
}

export type AnalysisStatus = "off" | "starting" | "on" | "error";

/**
 * 통화방 하나 = 분석 하나. 참가자 모두가 방에 들어오자마자 분석에 붙는다(토글 없음).
 * 각 브라우저는 자기 마이크만 trackId = 내 참가자 id 로 올린다 → STT 채널 수 = 참가자 수.
 * 결과(전사·경고·안내)는 같은 callId 의 SSE 로 모두가 똑같이 받는다.
 */
export function useAnalysis(micStream: MediaStream | null, joined: JoinedInfo | null, messages: ChatMessage[]) {
  const [status, setStatus] = useState<AnalysisStatus>("off");
  const [error, setError] = useState<string | null>(null);
  const [alert, setAlert] = useState<AnalysisAlert | null>(null);
  // 받은 경고 전부 (처음 경고 + 같은 단계에서 새로 나온 근거). alert 는 그중 가장 최근 것
  const [warnings, setWarnings] = useState<AnalysisAlert[]>([]);
  const [action, setAction] = useState<AnalysisAction | null>(null);
  const [tracks, setTracks] = useState<Record<string, UploaderState>>({});
  const [lines, setLines] = useState<TranscriptLine[]>([]);
  const [streamDown, setStreamDown] = useState(false);
  const [stateDown, setStateDown] = useState(false);
  const [connectionWarning, setConnectionWarning] = useState(false);
  const trackStates = Object.values(tracks);
  const connectionFailed = streamDown || stateDown || trackStates.some((state) => state === "retrying" || state === "stopped" || state === "rejected");
  const connectionReady = status === "on" && !connectionFailed && trackStates.length > 0 && trackStates.every((state) => state === "open");
  const analysisActive = status === "on" || status === "starting";

  // 재접속 직후 다시 끊겨도 경고를 유지하고, 정상 연결이 지속될 때만 숨긴다.
  useEffect(() => {
    if (!analysisActive) {
      setConnectionWarning(false);
      return;
    }
    if (connectionFailed) {
      setConnectionWarning(true);
      return;
    }
    if (!connectionReady || !connectionWarning) return;
    const timer = setTimeout(() => setConnectionWarning(false), CONNECTION_RECOVERY_MS);
    return () => clearTimeout(timer);
  }, [analysisActive, connectionFailed, connectionReady, connectionWarning]);

  const connectionDegraded = analysisActive && (connectionFailed || connectionWarning);
  const [progress, setProgress] = useState(EMPTY_PROGRESS);
  const progressRef = useRef(EMPTY_PROGRESS);
  const judgedEventRef = useRef(0);
  const refreshRef = useRef<(() => void) | null>(null);
  // 최신 위험 판단은 새 작업의 진행·실패와 관계없이 유지한다.
  const [judged, setJudged] = useState<Judged>(NOT_JUDGED);
  const [riskHistory, setRiskHistory] = useState<RiskSample[]>([]);
  const [riskLive, setRiskLive] = useState(false);
  const riskStartRef = useRef<number | null>(null);
  const riskLastReceivedRef = useRef<number | null>(null);
  const warningScoreRef = useRef<number | null>(null);
  const warningEventRef = useRef(0);
  const riskSegmentRef = useRef(0);
  const riskGapRef = useRef(false);
  const callRef = useRef<AnalysisCall | null>(null);
  const generationRef = useRef(0);
  const startingRef = useRef(false);
  const sourceRef = useRef<EventSource | null>(null);
  const uploadersRef = useRef(new Map<string, PcmUploader>());
  const lastSeqRef = useRef(0);
  const seenEventsRef = useRef(new Set<number>());
  const { checks: chatChecks, retry: retryChatCheck, receiveChat, receiveResult: receiveChatResult, reset: resetChat } =
    useChatUrlAnalysis(messages, joined?.self.id, status, callRef, progress, streamDown || stateDown);

  const recordRisk = useCallback((score: number | null | undefined, receivedAt = Date.now()) => {
    if (typeof score !== "number" || !Number.isFinite(score) || score < 0 || score > 100 || riskStartRef.current === null) return;
    if (riskGapRef.current || (riskLastReceivedRef.current !== null && receivedAt - riskLastReceivedRef.current > RISK_SAMPLE_STALE_MS)) {
      riskSegmentRef.current += 1;
      riskGapRef.current = false;
    }
    riskLastReceivedRef.current = receivedAt;
    setRiskLive(true);
    const sample: RiskSample = { receivedAt, elapsedMs: Math.max(0, receivedAt - riskStartRef.current), score, segment: riskSegmentRef.current };
    setRiskHistory((previous) => {
      const last = previous.at(-1);
      if (last && sample.elapsedMs < last.elapsedMs) return previous;
      // 같은 점수가 이어지면 양 끝만 남겨 장시간 통화의 기록량을 제한한다.
      const beforeLast = previous.at(-2);
      const flat = last?.score === score && last.segment === sample.segment && beforeLast?.score === score && beforeLast.segment === sample.segment;
      return [...(flat ? previous.slice(0, -1) : previous), sample].slice(-RISK_HISTORY_LIMIT);
    });
  }, []);

  const receiveJob = useCallback((event: JobEvent) => {
    const call = callRef.current;
    if (!call) return;
    const next = receiveAnalysis(progressRef.current, event, call.callId);
    if (next === progressRef.current) return;
    progressRef.current = next;
    setProgress(next);
    if (isResult(event)) receiveChatResult(event);
    if (isResult(event) && event.call_analyzed !== false && event.adoptedCurrent && next.current?.jobId === event.jobId && event.eventSeq > judgedEventRef.current) {
      judgedEventRef.current = event.eventSeq;
      setJudged({ analyzedTo: event.analyzedTo, score: event.score, action: event.action, reason: event.reason ?? null });
      recordRisk(warningScoreRef.current ?? event.score);
    }
  }, [recordRisk, receiveChatResult]);

  const onTrackState = useCallback((trackId: string, state: UploaderState, detail?: string) => {
    setTracks((prev) => ({ ...prev, [trackId]: state }));
    if (state === "rejected") setError(`음성 업로드 거절 (${trackId}: ${detail})`);
  }, []);

  const startUpload = useCallback(
    (trackId: string, stream: MediaStream) => {
      const call = callRef.current;
      if (!call || uploadersRef.current.has(trackId)) return;
      const up = new PcmUploader(call, trackId, stream, onTrackState);
      uploadersRef.current.set(trackId, up);
      up.start().catch((e) => {
        uploadersRef.current.delete(trackId);
        setError(`오디오 처리 실패: ${e instanceof Error ? e.message : e}`);
      });
    },
    [onTrackState],
  );

  const disable = useCallback(() => {
    generationRef.current += 1;
    startingRef.current = false;
    sourceRef.current?.close();
    sourceRef.current = null;
    uploadersRef.current.forEach((u) => u.stop());
    uploadersRef.current.clear();
    callRef.current = null;
    resetChat();
    lastSeqRef.current = 0;
    seenEventsRef.current.clear();
    judgedEventRef.current = 0;
    progressRef.current = EMPTY_PROGRESS;
    setProgress(EMPTY_PROGRESS);
    setTracks({});
    setLines([]);
    setStreamDown(false);
    setStateDown(false);
    setJudged(NOT_JUDGED);
    setRiskHistory([]);
    setRiskLive(false);
    riskStartRef.current = null;
    riskLastReceivedRef.current = null;
    warningScoreRef.current = null;
    warningEventRef.current = 0;
    riskSegmentRef.current = 0;
    riskGapRef.current = false;
    setAlert(null);
    setWarnings([]);
    setAction(null);
    setStatus("off");
  }, [resetChat]);

  const enable = useCallback(async () => {
    if (callRef.current || startingRef.current || !micStream || !joined) return;
    startingRef.current = true;
    const generation = ++generationRef.current;
    setError(null);
    setStatus("starting");
    riskStartRef.current = Date.now();
    try {
      const call = await createAnalysisCall(joined.callId);
      if (generationRef.current !== generation) return;
      startingRef.current = false;
      callRef.current = call;

      const source = new EventSource(analysisEventsUrl(call));
      sourceRef.current = source;
      // 다시 붙으면 Last-Event-ID 로 놓친 것부터 재생된다. 이미 본 eventSeq 는 버린다
      const fresh = (e: MessageEvent) => {
        if (callRef.current !== call) return null;
        const data = JSON.parse(e.data);
        if (data.callId && data.callId !== call.callId) return null;
        if (!Number.isSafeInteger(data.eventSeq) || seenEventsRef.current.has(data.eventSeq)) return null;
        seenEventsRef.current.add(data.eventSeq);
        lastSeqRef.current = Math.max(lastSeqRef.current, data.eventSeq);
        return data;
      };
      source.addEventListener("utterance", (e) => {
        const d = fresh(e as MessageEvent);
        if (d) setLines((prev) => [...prev.filter((line) => line.seq !== d.seq), d].sort((a, b) => a.seq - b.seq));
      });
      source.addEventListener("chat_received", (e) => {
        const data = fresh(e as MessageEvent);
        if (data) receiveChat(data);
      });
      const receiveWarning = (e: Event) => {
        const d = fresh(e as MessageEvent);
        if (d) {
          const warning: AnalysisAlert = { ...d, evidenceSeqs: d.evidenceSeqs ?? d.evidence_seqs, contextSeqs: d.context_seqs,
            findings: d.findings?.map((finding: AnalysisFinding) => ({ ...finding, evidenceSeqs: finding.evidenceSeqs ?? finding.evidence_seqs ?? [], contextSeqs: finding.context_seqs ?? [] })),
            receivedAt: Date.now() };
          if (warningEventRef.current < warning.eventSeq) {
            warningEventRef.current = warning.eventSeq;
            warningScoreRef.current = warning.score;
          }
          setWarnings((prev) => [...prev, warning].sort((a, b) => a.eventSeq - b.eventSeq));
          recordRisk(warningScoreRef.current ?? warning.score, warning.receivedAt);
          setAlert((prev) => !prev || prev.eventSeq < warning.eventSeq ? warning : prev);
        }
      };
      source.addEventListener("alert", receiveWarning);
      // 단계는 그대로인데 AI 가 새 발화에서 다시 피싱으로 판정: 최신 근거·안내로 바꾸고 이력에 쌓는다
      source.addEventListener("warning", receiveWarning);
      source.addEventListener("action", (e) => {
        const d = fresh(e as MessageEvent);
        if (d) setAction((prev) => !prev || prev.eventSeq < d.eventSeq ? d : prev);
      });
      for (const type of ["analysis_progress", "analysis_result"]) source.addEventListener(type, (e) => {
        const data = fresh(e as MessageEvent);
        if (data) receiveJob(data);
      });
      source.onopen = () => {
        if (callRef.current !== call) return;
        setStatus("on");
        setStreamDown(false);
        refreshRef.current?.();
      };
      // EventSource 가 알아서 다시 붙는다. 그동안 화면이 "듣는 중"으로 남지 않게 표시만 한다
      source.onerror = () => { if (callRef.current !== call) return; setStreamDown(true); setRiskLive(false); riskGapRef.current = true; };

      startUpload(joined.self.id, micStream);
      setStatus("on");
    } catch (e) {
      if (generationRef.current !== generation) return;
      disable();
      setStatus("error");
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [micStream, joined, startUpload, disable, recordRisk, receiveJob, receiveChat]);

  // 방에 들어와 마이크가 준비되면 통화마다 한 번 자동으로 켠다.
  // 그 뒤 사용자가 토글로 끄면 꺼진 채로 둔다 (다시 켜는 건 토글). 실패해도 자동으로 다시 시도하지 않는다
  const autoStartedFor = useRef<string | null>(null);
  useEffect(() => {
    if (!micStream || !joined || autoStartedFor.current === joined.callId) return;
    autoStartedFor.current = joined.callId;
    void enable();
  }, [micStream, joined, enable]);

  // 첫 진입·재접속 시와 1.5초마다 서버 스냅샷을 SSE와 병합한다.
  useEffect(() => {
    if (status !== "on") return;
    let cancelled = false;
    let inFlight: AbortController | null = null;
    const tick = async (force = false) => {
      const call = callRef.current;
      if (!call || (inFlight && !force)) return;
      inFlight?.abort();
      const request = new AbortController();
      inFlight = request;
      const seqAtRequest = lastSeqRef.current;
      try {
        const s = await getAnalysisState(call, request.signal);
        if (!cancelled && inFlight === request && callRef.current === call) {
          setStateDown(false);
          const events = [s.analysis_progress, s.analysis_result].filter((event): event is JobEvent => !!event).sort((a, b) => a.eventSeq - b.eventSeq);
          for (const event of events) receiveJob(event);
          // 조회 도중 도착한 SSE 결과를 오래된 HTTP 응답으로 덮지 않는다.
          const snapshotFresh = lastSeqRef.current === seqAtRequest && (s.last_event_seq ?? 0) >= judgedEventRef.current;
          if (snapshotFresh) setJudged((prev) => ({
            ...prev, analyzedTo: s.analyzed_to ?? prev.analyzedTo,
            score: s.current_score ?? prev.score, action: s.action ?? prev.action, reason: s.reason ?? prev.reason,
          }));
          // 경고를 우선 표시하는 기존 점수 정책을 그래프에도 동일하게 적용한다.
          if (snapshotFresh) recordRisk(warningScoreRef.current ?? s.current_score);
        }
      } catch {
        if (!cancelled && inFlight === request && callRef.current === call) {
          riskGapRef.current = true;
          setRiskLive(false);
          setStateDown(true);
        }
        // 조회 실패는 AI 분석 실패와 구분하며 다음 주기에 다시 읽는다.
      } finally {
        if (inFlight === request) inFlight = null;
      }
    };
    refreshRef.current = () => { void tick(true); };
    void tick();
    const id = setInterval(tick, 1500);
    return () => { cancelled = true; inFlight?.abort(); refreshRef.current = null; clearInterval(id); };
  }, [status, recordRisk, receiveJob]);

  // 통화가 끝나면(마이크나 방이 사라지면) 분석도 끈다
  useEffect(() => {
    if (!micStream || !joined) disable();
  }, [micStream, joined, disable]);

  useEffect(() => () => disable(), [disable]);

  const reply = useCallback(
    async (inputType: InputType, value: string) => {
      const call = callRef.current;
      if (!call) return;
      try {
        await sendAnalysisInput(call, inputType, value, action?.eventSeq);
      } catch (e) {
        setError(e instanceof Error ? e.message : String(e));
      }
    },
    [action],
  );

  return { status, error, alert, warnings, action, tracks, lines, streamDown, stateDown, connectionDegraded, connectionReady, progress, judged, riskHistory, riskLive, chatChecks, retryChatCheck, enable, disable, reply };
}
