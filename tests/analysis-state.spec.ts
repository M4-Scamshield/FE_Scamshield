import { test, expect, type Page, type Route } from "@playwright/test";
import { setup, join } from "./helpers/call";
import { EMPTY_PROGRESS, receiveAnalysis, statusForSeq, jobStatus } from "../src/hooks/analysis/analysisState";
import type { AnalysisProgressEvent, AnalysisResultEvent } from "../src/api/analysis/analysisApi";

const job = { callId: "analysis-state", jobId: 1, attempt: 1, stateVersion: 0, coveredFrom: 1, coveredTo: 3 };
const progress = (eventSeq: number, overrides = {}): AnalysisProgressEvent => ({
  ...job, eventSeq, progress: { status: "analyzing", stage: "jev", attempt: 1, seqs: [1, 2, 3] }, ...overrides,
});
const result = (eventSeq: number, overrides = {}): AnalysisResultEvent => ({
  ...job, eventSeq, analysis_status: "completed", status: "정상", score: 0, action: "OBSERVE",
  failures: [], successfulSeqs: [1, 2, 3], failedSeqs: [], analyzedTo: 3, adoptedCurrent: true, stateApplied: true, ...overrides,
});

test("coverage revokes previous success, excludes failures, and rejects stale or foreign jobs", () => {
  let state = receiveAnalysis(EMPTY_PROGRESS, result(5), job.callId);
  state = receiveAnalysis(state, result(10, { jobId: 2, stateVersion: 1, analysis_status: "failed", analyzedTo: 1,
    successfulSeqs: [1, 3], failedSeqs: [2], adoptedCurrent: false }), job.callId);
  expect([1, 2, 3].map((seq) => statusForSeq(state, seq))).toEqual(["completed", "failed", "completed"]);
  const final = state;
  for (const event of [progress(11, { jobId: 2, stateVersion: 1 }), result(9, { jobId: 2, stateVersion: 1 }),
    progress(12, { callId: "other" }), progress(13, { jobId: 2, stateVersion: 1, attempt: 0 })]) {
    state = receiveAnalysis(state, event, job.callId);
    expect(state).toBe(final);
  }
  state = receiveAnalysis(state, progress(2, { jobId: 0 }), job.callId);
  expect(state.current?.jobId).toBe(2);
  expect(statusForSeq(state, 2)).toBe("failed");
  state = receiveAnalysis(state, result(15, { jobId: 3, stateVersion: 2 }), job.callId);
  expect(statusForSeq(state, 2)).toBe("completed");
});

test("stage completion never completes a job and unknown failures do not turn into zero-score success", () => {
  let state = receiveAnalysis(EMPTY_PROGRESS, progress(1, { progress: { status: "completed", seqs: [1] } }), job.callId);
  expect(jobStatus(state.current!)).toBe("analyzing");
  expect(statusForSeq(state, 3)).toBe("analyzing");
  state = receiveAnalysis(state, result(2, { analysis_status: "failed", score: null, adoptedCurrent: false,
    analyzedTo: 0, successfulSeqs: [], failedSeqs: [], failures: [{ stage: "llm", code: "TIMEOUT", state: null, attempts: 4, seqs: [] }] }), job.callId);
  expect([1, 2, 3].map((seq) => statusForSeq(state, seq))).toEqual(["failed", "failed", "failed"]);
});

test.beforeEach(async ({ context }) => {
  await setup(context);
  await context.route("**/api/analysis/calls", (route) => route.fulfill({ json: { callId: job.callId, token: "test", expiresInSeconds: 3600 } }));
  await context.route("**/api/analysis/calls/analysis-state", (route) => route.fulfill({ json: { current_score: null } }));
  await context.routeWebSocket(/\/ws\/audio\?/, (socket) => socket.onMessage(() => {}));
  await context.addInitScript(() => {
    class Events extends EventTarget {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { super(); (window as any).__events = this; queueMicrotask(() => this.onopen?.()); }
      close() { (window as any).__events = null; }
    }
    (window as any).EventSource = Events;
  });
});

async function publish(page: Page, type: string, data: object) {
  await page.evaluate(({ type, data }) => (window as any).__events.dispatchEvent(new MessageEvent(type, { data: JSON.stringify(data) })), { type, data });
}
async function open(page: Page) {
  await join(page, "나");
  await expect.poll(() => page.evaluate(() => !!(window as any).__events)).toBe(true);
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
}

test("keeps risk alongside retries and failure, separates context, and restores on reconnect", async ({ page, context }) => {
  await open(page);
  for (let seq = 1; seq <= 3; seq++) await publish(page, "utterance", { eventSeq: seq, seq, kind: "SPEECH", trackId: "participant-1", text: `발화 ${seq}` });
  await publish(page, "alert", { eventSeq: 4, level: "WARN", score: 90, reason: "송금 요구", evidence_seqs: [3], context_seqs: [1] });
  await publish(page, "analysis_progress", progress(5));
  const notice = page.getByTestId("analysis-progress");
  await expect(notice).toHaveAttribute("data-status", "analyzing");
  await publish(page, "analysis_progress", progress(6, { progress: { status: "analyzing", attempt: 4, seqs: [1, 2, 3] } }));
  await expect(notice).toContainText("재시도 4/4");
  await expect(page.getByRole("meter", { name: "AI 분석 위험도" })).toHaveAttribute("aria-valuenow", "90");
  await expect(page.locator("#line-1")).not.toHaveAttribute("data-evidence");
  await expect(page.locator("#line-2")).not.toHaveAttribute("data-evidence");
  await expect(page.locator("#line-3")).toHaveAttribute("data-evidence", "true");
  await page.getByRole("button", { name: "보조 맥락 1개 보기" }).click();
  await page.getByRole("list", { name: "보조 맥락 발화 목록" }).getByRole("button").click();
  await expect(page.locator("#line-1")).toHaveClass(/context-flash/);
  await expect(page.locator("#line-1")).not.toHaveClass(/(^|\s)flash(\s|$)/);
  await expect(page.getByTestId("person-participant-1")).not.toHaveAttribute("data-evidence-active");
  const failed = result(7, { analysis_status: "failed", score: null, adoptedCurrent: false, analyzedTo: 1,
    successfulSeqs: [1], failedSeqs: [2, 3], failures: [{ stage: "llm", code: "CALL_FAILED", state: "F1", attempts: 4, seqs: [2, 3] }] });
  await publish(page, "analysis_result", failed);
  await expect(notice).toHaveAttribute("data-status", "failed");
  await expect(page.locator("#line-2")).toContainText("분석 실패");
  await expect(page.locator("#line-3")).toContainText("위험 신호");
  await expect(page.locator("#line-3")).toContainText("분석 실패");
  await page.screenshot({ path: "test-results/analysis-failed-with-risk.png", animations: "disabled" });
  await publish(page, "analysis_progress", progress(8));
  await expect(notice).toHaveAttribute("data-status", "failed");
  await page.evaluate(() => (window as any).__events.onerror());
  await expect(notice).toContainText("분석 서버 연결 확인 중");
  await expect(page.getByRole("meter", { name: "AI 분석 위험도" })).toHaveAttribute("aria-valuenow", "90");
  const next = progress(10, { jobId: 2, stateVersion: 1 });
  await context.route("**/api/analysis/calls/analysis-state", (route) => route.fulfill({ json: {
    last_event_seq: 10, current_score: 90, analysis_progress: next, analysis_result: failed,
  } }));
  await page.evaluate(() => (window as any).__events.onopen());
  await expect(notice).toHaveAttribute("data-status", "analyzing");
  await expect(page.getByTestId("analysis-connection")).toHaveCount(0);
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByTestId("analysis-verdict")).toContainText("위험이 감지됐어요");
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveText("90 / 100");
  await page.setViewportSize({ width: 390, height: 844 });
  await page.screenshot({ path: "test-results/analysis-progress-with-risk-mobile.png", animations: "disabled" });
});

test("late HTTP snapshots cannot overwrite newer SSE results or skip replayed transcript", async ({ page, context }) => {
  let pending: Route | undefined;
  await context.route("**/api/analysis/calls/analysis-state", (route) => { pending = route; });
  await open(page);
  await expect.poll(() => !!pending).toBe(true);
  await publish(page, "analysis_result", result(20, { jobId: 2, stateVersion: 1, score: 12 }));
  await pending!.fulfill({ json: { current_score: 90, last_event_seq: 10, analysis_result: result(10, { score: 90 }) } });
  await publish(page, "utterance", { eventSeq: 1, seq: 1, kind: "SPEECH", trackId: "participant-1", text: "재생된 발화" });
  await expect(page.locator("#line-1")).toContainText("재생된 발화");
  await expect(page.locator("#line-1")).toHaveAttribute("data-analysis-status", "completed");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveAttribute("aria-valuenow", "12");
  await expect(page.getByTestId("risk-chart-point")).toHaveAttribute("data-score", "12");
});

test("HTTP connection failure preserves the AI status and reconnect replaces a stalled request", async ({ page, context }) => {
  let mode: "fail" | "hold" | "recover" = "fail";
  let held = false;
  await context.route("**/api/analysis/calls/analysis-state", (route) => {
    if (mode === "hold") { held = true; return; }
    return mode === "fail" ? route.fulfill({ status: 503 }) : route.fulfill({ json: {
      current_score: 0, last_event_seq: 10, analysis_result: result(10),
    } });
  });
  await open(page);
  await publish(page, "analysis_progress", progress(5));
  const notice = page.getByTestId("analysis-progress");
  await expect(notice).toHaveAttribute("data-status", "analyzing");
  await expect(notice).toContainText("분석 서버 연결 확인 중");
  mode = "hold";
  await page.evaluate(() => (window as any).__events.onopen());
  await expect.poll(() => held).toBe(true);
  mode = "recover";
  await page.evaluate(() => { (window as any).__events.onerror(); (window as any).__events.onopen(); });
  await expect(notice).toHaveAttribute("data-status", "completed");
  await expect(page.getByTestId("analysis-connection")).toHaveCount(0);
});

test("restores failed and pending jobs from server snapshots after reload without replay", async ({ page, context }) => {
  let snapshot: object = { current_score: null, last_event_seq: 5, analysis_progress: progress(5) };
  await context.route("**/api/analysis/calls/analysis-state", (route) => route.fulfill({ json: snapshot }));
  await open(page);
  await expect(page.getByTestId("analysis-progress")).toHaveAttribute("data-status", "analyzing");
  snapshot = { current_score: null, last_event_seq: 6, analysis_progress: progress(5), analysis_result: result(6, {
    analysis_status: "failed", score: null, adoptedCurrent: false, analyzedTo: 0, successfulSeqs: [], failedSeqs: [1, 2, 3],
  }) };
  await page.reload();
  await page.getByRole("button", { name: "통화 시작", exact: true }).click();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByTestId("analysis-progress")).toHaveAttribute("data-status", "failed");
  await expect(page.getByTestId("analysis-verdict")).toContainText("분석 실패");
  await expect(page.getByTestId("analysis-verdict")).not.toContainText("안전해요");
  await expect(page.getByTestId("analysis-connection")).toHaveCount(0);
  await publish(page, "analysis_result", result(7, { jobId: 2, stateVersion: 1 }));
  await expect(page.getByTestId("analysis-progress")).toHaveAttribute("data-status", "completed");
  await expect(page.getByTestId("analysis-verdict")).toContainText("안전해요");
});
