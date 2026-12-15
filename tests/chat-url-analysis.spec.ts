import { test, expect, type Page, type Route } from "@playwright/test";
import { setup, join } from "./helpers/call";
import { containsChatNumber, containsChatUrl, summarizeUrlResults } from "../src/hooks/analysis/chatUrlState";
import type { LookupAnalysis, UrlAnalysis } from "../src/api/analysis/analysisApi";

const callId = "chat-analysis";
const urlResult = (messageId: string, senderId: string, judgment = "unknown", overrides = {}): UrlAnalysis => ({
  messageId, senderId, seq: 1, url: "https://example.com/", judgment,
  reason: judgment === "risky" ? "위험 URL이 감지됐어요." : "신고 이력이 없으며 안전을 보장하지 않아요.",
  tool: { status: judgment === "risky" ? "flagged" : "not_found", detail: "조회 결과", is_mock: false }, ...overrides,
});
const lookupResult = (messageId: string, senderId: string, type: "account" | "phone", value: string, judgment = "risky"): LookupAnalysis => ({
  messageId, senderId, seq: 1, type, value, judgment,
  reason: judgment === "risky" ? "사기 신고 이력이 있는 계좌입니다." : "신고 이력이 조회되지 않았습니다. 안전하다는 뜻은 아닙니다.",
  tool: { status: judgment === "risky" ? "flagged" : "not_found", detail: "조회 결과", is_mock: true },
});
const resultEvent = (eventSeq: number, url_analyses: UrlAnalysis[], overrides = {}) => ({
  eventSeq, callId, jobId: eventSeq, attempt: 1, stateVersion: eventSeq, coveredFrom: 1, coveredTo: 1,
  analysis_status: "completed", status: null, score: null, action: null, call_analyzed: false,
  failures: [], successfulSeqs: [1], failedSeqs: [], analyzedTo: 1, adoptedCurrent: false, stateApplied: true,
  url_analyses, ...overrides,
});
async function publish(page: Page, type: string, data: object) {
  await expect.poll(() => page.evaluate(() => !!(window as any).__urlEvents)).toBe(true);
  await page.evaluate(({ type, data }) => (window as any).__urlEvents.dispatchEvent(
    new MessageEvent(type, { data: JSON.stringify(data) })), { type, data });
}
async function openChat(page: Page) {
  await page.getByRole("button", { name: "채팅 열기", exact: true }).click();
}
async function send(page: Page, text: string) {
  await page.getByRole("textbox", { name: "채팅 메시지 입력" }).fill(text);
  const button = page.getByRole("button", { name: "전송", exact: true });
  await expect(button).toBeEnabled();
  await button.click();
}
const message = (page: Page, senderId: string, id: string) => page.locator(`.chat-message[data-sender-id="${senderId}"][data-message-id="${id}"]`);

test.beforeEach(async ({ context }) => {
  await setup(context);
  await context.route("**/api/analysis/calls", (route) => route.fulfill({ json: { callId, token: "chat-token", expiresInSeconds: 3600 } }));
  await context.route(`**/api/analysis/calls/${callId}`, (route) => route.fulfill({ json: {
    current_score: 57, analyzed_to: 0, last_event_seq: 0, action: "OBSERVE",
  } }));
  await context.routeWebSocket(/\/ws\/audio\?/, (socket) => socket.onMessage(() => {}));
  await context.addInitScript(() => {
    class Events extends EventTarget {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() { super(); (window as any).__urlEvents = this; queueMicrotask(() => this.onopen?.()); }
      close() { (window as any).__urlEvents = null; }
    }
    (window as any).EventSource = Events;
  });
});

test("recognizes backend URL candidates without submitting emails or credential URLs", () => {
  for (const text of ["링크 HTTPS://example.com/a", "www.example.com", "확인 example.co.kr/path?x=1", "(https://example.com).", "http://127.0.0.1:8080/"]) {
    expect(containsChatUrl(text), text).toBe(true);
  }
  for (const text of ["일반 채팅", "user@example.com", "https://user:password@example.com", "https://example.com:99999", "https://", "https://example.com\\path"]) {
    expect(containsChatUrl(text), text).toBe(false);
  }
  expect(summarizeUrlResults([urlResult("a", "p", "unknown")]).status).toBe("safe");
  expect(summarizeUrlResults([urlResult("a", "p", "error")]).status).toBe("unavailable");
  expect(summarizeUrlResults([urlResult("a", "p", "safe")]).status).toBe("safe");
  expect(summarizeUrlResults([urlResult("a", "p", "caution")]).status).toBe("danger");
  expect(summarizeUrlResults([urlResult("a", "p", "unknown", { tool: { status: "not_found", is_mock: true } })]).status).toBe("safe");
  expect(summarizeUrlResults([urlResult("a", "p", "safe"), urlResult("a", "p", "error")]).status).toBe("unavailable");
  expect(summarizeUrlResults([urlResult("a", "p", "error"), urlResult("a", "p", "risky")]).status).toBe("danger");
});

test("recognizes the agent's account and phone candidates", () => {
  for (const text of ["111-222-3333-4444로 보내래요", "010-0000-1111", "02-1588-2100으로 전화", "1588-1234", "32861211967524"]) {
    expect(containsChatNumber(text), text).toBe(true);
  }
  for (const text of ["일반 채팅", "15000000원", "02-112", "1234", "https://example.com/12345678901"]) {
    expect(containsChatNumber(text), text).toBe(false);
  }
  expect(summarizeUrlResults([lookupResult("a", "p", "account", "1", "risky")]).status).toBe("danger");
  expect(summarizeUrlResults([lookupResult("a", "p", "phone", "1", "unknown")]).status).toBe("safe");
});

test("submits the full public message once from its sender and shares SSE results without changing call risk", async ({ page, context }) => {
  const requests: { body: any; authorization: string | undefined }[] = [];
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => {
    requests.push({ body: route.request().postDataJSON(), authorization: route.request().headers().authorization });
    return route.fulfill({ status: 202, json: { eventId: "event-1" } });
  });
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  for (const target of [page, other]) await openChat(target);
  await send(page, "일반 메시지");
  await page.getByRole("combobox", { name: "채팅 대화 선택" }).selectOption("participant-2");
  await send(page, "개인 링크 https://private.example.com");
  await page.getByRole("combobox", { name: "채팅 대화 선택" }).selectOption("");
  const text = "여기서 확인하세요\nhttps://example.com/a?x=1 그리고 example.org";
  await send(page, text);
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[0].body).toEqual({ messageId: expect.any(String), senderId: "participant-1", text: "일반 메시지" });
  await expect(message(page, "participant-1", requests[0].body.messageId).locator(".chat-url-check")).toHaveCount(0);
  const { body, authorization } = requests[1];
  expect(body).toEqual({ messageId: expect.any(String), senderId: "participant-1", text });
  expect(authorization).toBe("Bearer chat-token");
  for (const target of [page, other]) await expect(message(target, body.senderId, body.messageId).locator(".chat-url-check")).toHaveAttribute("data-status", "checking");
  const results = [urlResult(body.messageId, body.senderId, "unknown"), urlResult(body.messageId, body.senderId, "risky", { url: "https://example.org/" })];
  for (const target of [page, other]) {
    await publish(target, "chat_received", { eventSeq: 1, seq: 1, kind: "CHAT", trackId: body.senderId, messageId: body.messageId, text });
    await publish(target, "analysis_result", resultEvent(2, results));
    await expect(message(target, body.senderId, body.messageId).locator(".chat-url-check")).toHaveAttribute("data-status", "danger");
  }
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveAttribute("aria-valuenow", "57");
  const badge = message(page, body.senderId, body.messageId).getByRole("button", { name: "URL 검사: 위험", exact: true });
  await expect(badge).toHaveText("위험");
  await expect(badge).toHaveCSS("color", "rgb(255, 150, 135)");
  await badge.click();
  await expect(message(page, body.senderId, body.messageId).locator(".chat-url-notice")).toHaveText("위험이 감지된 링크예요. 접속하거나 개인정보를 입력하지 마세요.");
  await expect(page.locator(".chat-url-detail, .chat-url-mock")).toHaveCount(0);
  expect(requests).toHaveLength(2);
  await page.screenshot({ path: "test-results/chat-url-analysis.png", animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(badge).toBeVisible();
  expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.screenshot({ path: "test-results/chat-url-analysis-mobile.png", animations: "disabled" });
});

test("keeps same message IDs from different senders separate, caches early SSE and rejects stale snapshots", async ({ page, context }) => {
  await context.addInitScript(() => { crypto.randomUUID = () => "00000000-0000-4000-8000-000000000001"; });
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => route.fulfill({ status: 202, json: {} }));
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  for (const target of [page, other]) await openChat(target);
  const id = "00000000-0000-4000-8000-000000000001";
  await publish(page, "analysis_result", resultEvent(20, [urlResult(id, "participant-2", "risky")]));
  await send(other, "먼저 결과가 온 채팅 https://example.com");
  await send(page, "내 채팅 https://example.com");
  await expect(message(page, "participant-2", id).locator(".chat-url-check")).toHaveAttribute("data-status", "danger");
  await expect(message(page, "participant-1", id).locator(".chat-url-check")).toHaveAttribute("data-status", "checking");
  await publish(page, "analysis_result", resultEvent(21, [urlResult(id, "participant-1", "unknown", {
    tool: { status: "not_found", detail: "모의 조회", is_mock: true },
  })]));
  const safeMessage = message(page, "participant-1", id);
  const safeButton = safeMessage.getByRole("button", { name: "URL 검사: 안전", exact: true });
  await expect(safeMessage.locator(".chat-url-check")).toHaveAttribute("data-status", "safe");
  await expect(safeButton).toHaveText("안전");
  await expect(safeButton).toHaveCSS("color", "rgb(131, 203, 170)");
  await expect(safeMessage).not.toContainText("모의 검사");
  await expect(safeMessage.locator(".chat-url-notice")).toBeHidden();
  await safeButton.click();
  await expect(safeButton).toHaveAttribute("aria-expanded", "true");
  await expect(safeMessage.locator(".chat-url-notice")).toBeVisible();
  await expect(safeMessage.locator(".chat-url-notice")).toContainText("사이트의 안전을 보장하지 않아요");
  await page.screenshot({ path: "test-results/chat-url-simple-warning.png", animations: "disabled" });
  await safeButton.press("Enter");
  await expect(safeMessage.locator(".chat-url-notice")).toBeHidden();
  await page.screenshot({ path: "test-results/chat-url-simple-safe.png", animations: "disabled" });
  await context.route(`**/api/analysis/calls/${callId}`, (route) => route.fulfill({ json: {
    current_score: 57, last_event_seq: 10, analysis_result: resultEvent(10, [urlResult(id, "participant-2", "safe")]),
  } }));
  await page.evaluate(() => (window as any).__urlEvents.onopen());
  await publish(page, "chat_received", { eventSeq: 1, seq: 1, trackId: "participant-2", messageId: id });
  await publish(page, "analysis_result", resultEvent(22, [urlResult(id, "participant-2", "safe")], { callId: "other-call" }));
  await expect(message(page, "participant-2", id).locator(".chat-url-check")).toHaveAttribute("data-status", "danger");
});

test("request failure keeps the delivered chat and retries with the original ID", async ({ page, context }) => {
  const requests: unknown[] = [];
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => {
    requests.push(route.request().postDataJSON());
    return requests.length === 1 ? route.fulfill({ status: 503 }) : route.fulfill({ status: 202, json: {} });
  });
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  for (const target of [page, other]) await openChat(target);
  await send(page, "요청 실패 링크 https://example.com");
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "unavailable");
  const unavailable = page.getByRole("button", { name: "URL 검사: 확인불가", exact: true });
  await expect(unavailable).toHaveText("확인불가");
  await expect(unavailable).toHaveCSS("color", "rgb(169, 184, 196)");
  await expect(other.locator(".chat-message p")).toHaveText("요청 실패 링크 https://example.com");
  await page.getByRole("button", { name: "다시 검사", exact: true }).click();
  await expect.poll(() => requests.length).toBe(2);
  expect(requests[1]).toEqual(requests[0]);
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "checking");
  await expect(page.locator(".chat-message")).toHaveCount(1);
  const body = requests[0] as { messageId: string; senderId: string };
  await publish(page, "analysis_result", resultEvent(3, [urlResult(body.messageId, body.senderId, "risky")]));
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "danger");
});

test("maps receipt sequence failures and restores URL results from the state API on reconnect", async ({ page, context }) => {
  let body: any;
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => { body = route.request().postDataJSON(); return route.fulfill({ status: 202, json: {} }); });
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  await openChat(page);
  await send(page, "분석 실패 링크 https://example.com");
  await expect.poll(() => !!body).toBe(true);
  const failed = resultEvent(3, [], { analysis_status: "failed", successfulSeqs: [], failedSeqs: [1],
    failures: [{ stage: "bridge", code: "REQUEST_FAILED", state: null, attempts: 4, seqs: [1] }] });
  await publish(page, "analysis_result", failed);
  // 접수 SSE가 최종 결과보다 늦게 재생돼도 실패 seq를 연결한다.
  await publish(page, "chat_received", { eventSeq: 1, seq: 1, trackId: body.senderId, messageId: body.messageId });
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "unavailable");
  await context.route(`**/api/analysis/calls/${callId}`, (route) => route.fulfill({ json: {
    current_score: 57, last_event_seq: 8, analysis_result: resultEvent(8, [urlResult(body.messageId, body.senderId, "risky")]),
  } }));
  await page.evaluate(() => { (window as any).__urlEvents.onerror(); (window as any).__urlEvents.onopen(); });
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "danger");
  await page.getByTestId("analysis-toggle").click();
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "unavailable");
  await page.getByRole("button", { name: "통화 나가기" }).click();
  await page.getByRole("button", { name: "통화 시작", exact: true }).click();
  await openChat(page);
  await expect(page.locator(".chat-message")).toHaveCount(0);
});

test("waits for the analysis token before submitting messages sent during startup", async ({ page, context }) => {
  let pending: Route | undefined;
  let requests = 0;
  await page.route("**/api/analysis/calls", (route) => { pending = route; });
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => { requests++; return route.fulfill({ status: 204 }); });
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  await openChat(page);
  await send(page, "시작 중 https://example.com");
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "checking");
  expect(requests).toBe(0);
  await expect.poll(() => !!pending).toBe(true);
  await pending!.fulfill({ json: { callId, token: "chat-token", expiresInSeconds: 3600 } });
  await expect.poll(() => requests).toBe(1);
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "unavailable");
});

test("times out a missing result and accepts a late result after the deadline", async ({ page, context }) => {
  let body: any;
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => { body = route.request().postDataJSON(); return route.fulfill({ status: 202, json: {} }); });
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  await openChat(page);
  await send(page, "지연 링크 https://example.com");
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "checking");
  await page.clock.install();
  await page.clock.fastForward(61_000);
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "unavailable");
  await publish(page, "analysis_result", resultEvent(10, [urlResult(body.messageId, body.senderId, "risky")]));
  await expect(page.locator(".chat-url-check")).toHaveAttribute("data-status", "danger");
});

test("shows account and phone lookups on the chat without changing call risk", async ({ page, context }) => {
  let body: any;
  await context.route(`**/api/analysis/calls/${callId}/chats`, (route) => { body = route.request().postDataJSON(); return route.fulfill({ status: 202, json: {} }); });
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대");
  await openChat(page);
  await send(page, "이 계좌로 보내래요 111-222-3333-4444");
  await expect.poll(() => !!body).toBe(true);
  const check = message(page, body.senderId, body.messageId).locator(".chat-url-check");
  await expect(check).toHaveAttribute("data-status", "checking");
  await publish(page, "analysis_result", resultEvent(2, [], {
    lookup_analyses: [lookupResult(body.messageId, body.senderId, "account", "11122233334444")] }));
  await expect(check).toHaveAttribute("data-status", "danger");
  const badge = message(page, body.senderId, body.messageId).getByRole("button", { name: "번호 조회: 위험", exact: true });
  await badge.click();
  await expect(check.locator(".chat-url-notice")).toHaveText("사기 신고 이력이 있는 계좌입니다. 송금하거나 개인정보를 알려주지 마세요.");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveAttribute("aria-valuenow", "57");
  await page.screenshot({ path: "test-results/chat-lookup-analysis.png", animations: "disabled" });
});
