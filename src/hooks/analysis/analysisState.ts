import type { AnalysisProgressEvent, AnalysisResultEvent } from "../../api/analysis/analysisApi";

export type SegmentStatus = "analyzing" | "completed" | "failed";
export type JobEvent = AnalysisProgressEvent | AnalysisResultEvent;
interface Coverage { from: number; to: number; status: SegmentStatus; eventSeq: number }
export interface AnalysisProgressState {
  jobs: Record<number, JobEvent>;
  current: JobEvent | null;
  coverage: Coverage[];
}
export const EMPTY_PROGRESS: AnalysisProgressState = { jobs: {}, current: null, coverage: [] };
export const isResult = (event: JobEvent): event is AnalysisResultEvent => "analysis_status" in event;
// 단계별 completed/failed 콜백은 작업 완료가 아니다. 최종 결과만 완료·실패를 확정한다.
export const jobStatus = (event: JobEvent): SegmentStatus => isResult(event) ? event.analysis_status : "analyzing";

function cover(coverage: Coverage[], next: Coverage): Coverage[] {
  if (next.from > next.to) return coverage;
  let pending = [next];
  const kept: Coverage[] = [];
  for (const old of coverage) {
    if (old.to < next.from || old.from > next.to) { kept.push(old); continue; }
    if (old.eventSeq > next.eventSeq) {
      kept.push(old);
      pending = pending.flatMap((part) => part.to < old.from || part.from > old.to ? [part] : [
        ...(part.from < old.from ? [{ ...part, to: old.from - 1 }] : []),
        ...(part.to > old.to ? [{ ...part, from: old.to + 1 }] : []),
      ]);
    } else {
      if (old.from < next.from) kept.push({ ...old, to: next.from - 1 });
      if (old.to > next.to) kept.push({ ...old, from: next.to + 1 });
    }
  }
  return [...kept, ...pending].sort((a, b) => a.from - b.from);
}

/** SSE와 상태 조회가 순서에 상관없이 같은 작업/발화 상태로 수렴한다. */
export function receiveAnalysis(state: AnalysisProgressState, event: JobEvent, callId: string): AnalysisProgressState {
  if (event.callId !== callId || !Number.isSafeInteger(event.eventSeq)) return state;
  const old = state.jobs[event.jobId];
  if (old && (old.eventSeq >= event.eventSeq || old.attempt > event.attempt || old.stateVersion > event.stateVersion
    || (old.attempt === event.attempt && (old.coveredFrom !== event.coveredFrom || old.coveredTo !== event.coveredTo))
    || (isResult(old) && !isResult(event)))) return state;
  let coverage = state.coverage;
  const add = (from: number, to: number, status: SegmentStatus) => {
    coverage = cover(coverage, { from, to, status, eventSeq: event.eventSeq });
  };
  if (isResult(event)) {
    // coveredTo는 처리 대상일 뿐 성공 지점이 아니다. 실패는 이전 성공 구간에서도 제거한다.
    if (event.analyzedTo > 0) add(1, event.analyzedTo, "completed");
    for (const seq of event.successfulSeqs ?? []) add(seq, seq, "completed");
    const failures = event.failures ?? [];
    const failed = [...(event.failedSeqs ?? []), ...failures.flatMap((failure) => failure.seqs)];
    if (event.analysis_status === "failed" && (failed.length === 0 || failures.some((failure) => failure.seqs.length === 0))) {
      add(event.coveredFrom, event.coveredTo, "failed");
    }
    for (const seq of failed) add(seq, seq, "failed");
  } else {
    add(event.coveredFrom, event.coveredTo, "analyzing");
  }
  const current = state.current;
  const newerJob = !current || event.stateVersion > current.stateVersion
    || (event.stateVersion === current.stateVersion && event.jobId > current.jobId);
  return {
    jobs: { ...state.jobs, [event.jobId]: event }, coverage,
    current: newerJob || current?.jobId === event.jobId ? event : current,
  };
}

export function statusForSeq(state: AnalysisProgressState, seq: number): SegmentStatus | null {
  return state.coverage.find((part) => part.from <= seq && seq <= part.to)?.status ?? null;
}
