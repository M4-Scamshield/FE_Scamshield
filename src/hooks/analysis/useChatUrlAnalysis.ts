import { useCallback, useEffect, useMemo, useRef, useState, type RefObject } from "react";
import { sendAnalysisChat, type AnalysisCall, type AnalysisResultEvent, type ChatReceivedEvent } from "../../api/analysis/analysisApi";
import { CHAT_HISTORY_LIMIT, type ChatMessage } from "../../types/chat";
import { statusForSeq, type AnalysisProgressState } from "./analysisState";
import { chatMessageKey, containsChatNumber, containsChatUrl, summarizeUrlResults, type ChatCheckResult, type ChatUrlCheck } from "./chatUrlState";
import type { AnalysisStatus } from "./useAnalysis";

const RESULT_WAIT_MS = 60_000;
interface Submission { state: "pending" | "accepted" | "failed" | "ignored"; reason?: string }
interface Result { eventSeq: number; results: ChatCheckResult[] }
const bounded = <T,>(map: Map<string, T>, key: string, value: T) => {
  const next = new Map(map);
  next.delete(key);
  next.set(key, value);
  if (next.size > CHAT_HISTORY_LIMIT) next.delete(next.keys().next().value!);
  return next;
};

/** SSE가 P2P 채팅보다 먼저 올 수 있어 결과와 접수 seq를 메시지와 별도로 보관한다. */
export function useChatUrlAnalysis(messages: ChatMessage[], selfId: string | undefined, status: AnalysisStatus,
  callRef: RefObject<AnalysisCall | null>, progress: AnalysisProgressState, disconnected: boolean) {
  const [receipts, setReceipts] = useState(new Map<string, ChatReceivedEvent>());
  const [results, setResults] = useState(new Map<string, Result>());
  const [submissions, setSubmissions] = useState(new Map<string, Submission>());
  const submitted = useRef(new Set<string>());
  const requests = useRef(new Map<string, AbortController>());
  const generation = useRef(0);
  const [now, setNow] = useState(Date.now);
  const [startedAt, setStartedAt] = useState(new Map<string, number>());
  // 전체채팅은 모두 분석에 보내고, 조회 대상(URL·계좌·전화번호)이 있는 메시지에만 검사 표시를 단다.
  const publicMessages = useMemo(() => messages.filter((message) => message.recipientId === undefined), [messages]);
  const urlMessages = useMemo(() => publicMessages.filter((message) => containsChatUrl(message.text) || containsChatNumber(message.text)), [publicMessages]);

  const reset = useCallback(() => {
    generation.current++;
    requests.current.forEach((request) => request.abort());
    requests.current.clear();
    submitted.current.clear();
    setSubmissions(new Map());
    setReceipts(new Map());
    setResults(new Map());
    setStartedAt(new Map());
  }, []);

  const receiveChat = useCallback((event: ChatReceivedEvent) => {
    if (!Number.isSafeInteger(event.seq) || typeof event.trackId !== "string" || typeof event.messageId !== "string") return;
    const key = chatMessageKey(event.trackId, event.messageId);
    setReceipts((previous) => (previous.get(key)?.eventSeq ?? -1) >= event.eventSeq ? previous : bounded(previous, key, event));
  }, []);

  const receiveResult = useCallback((event: AnalysisResultEvent) => {
    const groups = new Map<string, ChatCheckResult[]>();
    for (const result of [...(event.url_analyses ?? []), ...(event.lookup_analyses ?? [])]) {
      const key = chatMessageKey(result.senderId, result.messageId);
      groups.set(key, [...(groups.get(key) ?? []), result]);
    }
    if (!groups.size) return;
    setResults((previous) => {
      let next = previous;
      for (const [key, items] of groups) {
        if ((next.get(key)?.eventSeq ?? -1) >= event.eventSeq) continue;
        next = bounded(next, key, { eventSeq: event.eventSeq, results: items });
      }
      return next;
    });
  }, []);

  useEffect(() => {
    const call = callRef.current;
    if (status !== "on" || !call || !selfId) return;
    const currentGeneration = generation.current;
    setStartedAt((previous) => {
      let next = previous;
      for (const message of urlMessages) {
        const key = chatMessageKey(message.senderId, message.id);
        if (!next.has(key)) next = bounded(next, key, Date.now());
      }
      return next;
    });
    for (const message of publicMessages) {
      const key = chatMessageKey(message.senderId, message.id);
      // 수신자는 제출하지 않는다. 같은 ID의 재시도는 BE에서 중복 제거한다.
      if (message.senderId !== selfId || submitted.current.has(key)) continue;
      submitted.current.add(key);
      const request = new AbortController();
      requests.current.set(key, request);
      const timeout = setTimeout(() => request.abort(), 15_000);
      setSubmissions((previous) => bounded(previous, key, { state: "pending" }));
      void sendAnalysisChat(call, { messageId: message.id, senderId: message.senderId, text: message.text }, request.signal)
        .then((state) => {
          if (generation.current === currentGeneration) setSubmissions((previous) => bounded(previous, key, { state }));
        }).catch((cause: unknown) => {
          if (generation.current !== currentGeneration) return;
          const reason = request.signal.aborted ? "URL 검사 요청 시간이 초과됐어요." : cause instanceof Error ? cause.message : "URL 검사 요청을 보내지 못했어요.";
          setSubmissions((previous) => bounded(previous, key, { state: "failed", reason }));
        }).finally(() => { clearTimeout(timeout); if (requests.current.get(key) === request) requests.current.delete(key); });
    }
    const retained = new Set(messages.map((message) => chatMessageKey(message.senderId, message.id)));
    submitted.current.forEach((key) => { if (!retained.has(key)) submitted.current.delete(key); });
  }, [messages, publicMessages, urlMessages, selfId, status, callRef, submissions]);

  const retry = useCallback((senderId: string, messageId: string) => {
    const key = chatMessageKey(senderId, messageId);
    if (senderId !== selfId || submissions.get(key)?.state !== "failed") return;
    submitted.current.delete(key);
    setSubmissions((previous) => { const next = new Map(previous); next.delete(key); return next; });
    setStartedAt((previous) => bounded(previous, key, Date.now()));
  }, [selfId, submissions]);

  const checks = useMemo(() => {
    const next = new Map<string, ChatUrlCheck>();
    for (const message of urlMessages) {
      const key = chatMessageKey(message.senderId, message.id);
      const result = results.get(key);
      const submission = submissions.get(key);
      const receipt = receipts.get(key);
      const segment = receipt ? statusForSeq(progress, receipt.seq) : null;
      const unavailable = (reason: string, retryable = false): ChatUrlCheck => ({ status: "unavailable", reason, results: [], retryable });
      let check: ChatUrlCheck;
      if (result) check = summarizeUrlResults(result.results);
      else if (status === "off" || status === "error") check = unavailable("실시간 보호가 꺼져 있어 URL을 검사하지 못했어요.");
      else if (submission?.state === "failed") check = unavailable(submission.reason!, true);
      else if (submission?.state === "ignored") check = unavailable("서버가 검사 가능한 URL을 찾지 못했어요.");
      else if (segment === "failed" || segment === "completed") check = unavailable("URL 검사 결과를 받지 못했어요.");
      else if (disconnected) check = unavailable("분석 서버 연결을 확인하고 있어요. 연결되면 결과를 반영해요.");
      else if (now - (startedAt.get(key) ?? now) >= RESULT_WAIT_MS) check = unavailable("URL 검사 결과 수신이 지연되고 있어요. 결과가 도착하면 반영해요.");
      else check = { status: "checking", reason: "URL을 검사하고 있어요.", results: [] };
      next.set(key, check);
    }
    return next;
  }, [urlMessages, results, submissions, receipts, progress, status, disconnected, now, startedAt]);
  const waiting = [...checks.values()].some((check) => check.status === "checking");
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [waiting]);
  useEffect(() => () => { generation.current++; requests.current.forEach((request) => request.abort()); }, []);

  return { checks, retry, receiveChat, receiveResult, reset };
}
