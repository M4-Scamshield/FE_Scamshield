/**
 * 분석 서버(파이프라인, 8081) 호출. 팀 BE 와 달리 ApiResponse 로 감싸지 않은 JSON 을 준다.
 * 참가자마다 POST /api/analysis/calls 로 토큰을 받는다. 같은 room 이면 같은 callId(분석 하나)에 붙는다.
 */

export interface AnalysisCall {
  callId: string;
  token: string;
  expiresInSeconds: number;
}

export type InputType = "LINK" | "TEXT";

export interface AnalysisChatInput {
  messageId: string;
  senderId: string;
  text: string;
}

/** 전체채팅의 분석용 복사본. 재시도해도 WebRTC 메시지 ID를 그대로 사용한다. */
export async function sendAnalysisChat(call: AnalysisCall, message: AnalysisChatInput, signal?: AbortSignal): Promise<"accepted" | "ignored"> {
  const res = await fetch(`/api/analysis/calls/${encodeURIComponent(call.callId)}/chats`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${call.token}` },
    body: JSON.stringify(message),
    signal,
  });
  if (res.status === 204) return "ignored";
  if (res.status !== 202) throw new Error(`채팅 분석 요청 실패 (HTTP ${res.status})`);
  return "accepted";
}

export interface ChatReceivedEvent {
  eventSeq: number;
  callId?: string;
  seq: number;
  trackId: string;
  messageId: string;
}

/** 채팅의 계좌·전화번호 조회 결과. 통화 위험 점수에는 더하지 않는다. */
export interface LookupAnalysis {
  messageId: string;
  senderId: string;
  seq: number;
  type: "account" | "phone";
  value: string;
  judgment: string;
  reason: string;
  tool: { status: string; detail: string; is_mock: boolean };
}

export interface UrlAnalysis {
  messageId: string;
  senderId: string;
  seq: number;
  url: string;
  /** 현재 BE 계약은 risky | unknown | error. 미지원 판정은 확인 불가로 처리한다. */
  judgment: string;
  reason: string;
  tool: { status: string; detail: string; is_mock: boolean };
}

/** room = 시그널링 서버가 준 통화 id. 방이 열릴 때마다 새로 발급돼서 방 이름 재사용과 섞이지 않는다 */
export async function createAnalysisCall(room: string): Promise<AnalysisCall> {
  const res = await fetch("/api/analysis/calls", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ room }),
  });
  if (res.status === 429) throw new Error("잠시 뒤 다시 시도하세요 (통화 생성이 너무 잦음)");
  if (!res.ok) throw new Error(`분석 서버 연결 실패 (HTTP ${res.status})`);
  return res.json();
}

/** 사용자가 안내(ACQUIRE)에 답한 값. replyToEvent 는 그 안내의 eventSeq */
export async function sendAnalysisInput(call: AnalysisCall, inputType: InputType, value: string, replyToEvent?: number) {
  const res = await fetch(`/api/analysis/calls/${call.callId}/inputs`, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${call.token}` },
    body: JSON.stringify({ inputType, value, replyToEvent }),
  });
  if (!res.ok) throw new Error(`입력 전송 실패 (HTTP ${res.status})`);
}

/** SSE 주소. EventSource 는 헤더를 못 붙여서 토큰을 쿼리로 넘긴다 */
export const analysisEventsUrl = (call: AnalysisCall) =>
  `/api/analysis/calls/${call.callId}/events?token=${encodeURIComponent(call.token)}`;

/** 음성 업로드 WebSocket 주소. 참가자(trackId)마다 하나, 다시 붙을 때 epoch 를 올린다 */
export function audioSocketUrl(call: AnalysisCall, trackId: string, epoch: number): string {
  const proto = location.protocol === "https:" ? "wss" : "ws";
  const q = new URLSearchParams({ callId: call.callId, token: call.token, trackId, epoch: String(epoch) });
  return `${proto}://${location.host}/ws/audio?${q}`;
}

/** AI 판단 진행 상황. analyzed_to = 판단이 끝난 마지막 발화 seq, current_score = 가장 최근 판단의 위험도(0~100) */
export interface AnalysisState {
  call_id?: string;
  current_score?: number | null;
  analyzed_to?: number | null;
  risk_status?: string | null;
  last_event_seq?: number;
  analysis_progress?: AnalysisProgressEvent | null;
  analysis_result?: AnalysisResultEvent | null;
  /** 가장 최근 판단의 action 과 AI 근거. OBSERVE 인데 reason 이 있으면 AI 가 의심을 다시 확인해 오탐으로 본 것 */
  action?: string | null;
  reason?: string | null;
}

export interface AnalysisFailure {
  stage: string;
  code: string;
  state: string | null;
  attempts: number;
  seqs: number[];
}

interface AnalysisJobEvent {
  eventSeq: number;
  callId: string;
  jobId: number;
  /** BE 작업 시도. progress.attempt는 AI 단계 내 시도다. */
  attempt: number;
  stateVersion: number;
  coveredFrom: number;
  coveredTo: number;
}

export interface AnalysisProgressEvent extends AnalysisJobEvent {
  progress: {
    status: "analyzing" | "completed" | "failed";
    stage?: string | null;
    state?: string | null;
    attempt?: number;
    seqs: number[];
    failures?: AnalysisFailure[];
  };
}

export interface AnalysisFinding {
  code: string;
  name: string;
  points: number;
  reason?: string | null;
  message?: string | null;
  evidenceSeqs?: number[];
  evidence_seqs?: number[];
  context_seqs?: number[];
}

export interface AnalysisResultEvent extends AnalysisJobEvent {
  call_analyzed?: boolean;
  url_analyses?: UrlAnalysis[];
  lookup_analyses?: LookupAnalysis[];
  analysis_status: "completed" | "failed";
  status: string | null;
  score: number | null;
  action: string | null;
  message?: string | null;
  reason?: string | null;
  failures: AnalysisFailure[];
  successfulSeqs?: number[];
  failedSeqs?: number[];
  analyzedTo: number;
  adoptedCurrent: boolean;
  stateApplied: boolean;
  evidenceSeqs?: number[];
  evidence_seqs?: number[];
  context_seqs?: number[];
  findings?: AnalysisFinding[];
}

export async function getAnalysisState(call: AnalysisCall, signal?: AbortSignal): Promise<AnalysisState> {
  const res = await fetch(`/api/analysis/calls/${call.callId}`, { headers: { Authorization: `Bearer ${call.token}` }, signal });
  if (!res.ok) throw new Error(`상태 조회 실패 (HTTP ${res.status})`);
  return res.json();
}
