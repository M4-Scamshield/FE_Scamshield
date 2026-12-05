import { test, expect, type Page, type Route, type WebSocketRoute } from "@playwright/test";
import { setup, join } from "./helpers/call";

const completedResult = (score: number) => ({ eventSeq: 1, callId: "live-analysis", jobId: 1, attempt: 1,
  stateVersion: 0, coveredFrom: 1, coveredTo: 1, analysis_status: "completed", score, action: "OBSERVE",
  failures: [], successfulSeqs: [1], failedSeqs: [], analyzedTo: 1, adoptedCurrent: true, stateApplied: true });

test.beforeEach(async ({ context }) => {
  await setup(context);
  await context.route("**/api/analysis/calls", (route) => route.fulfill({ json: {
    callId: "live-analysis", token: "test-only", expiresInSeconds: 3600,
  } }));
  await context.route("**/api/analysis/calls/live-analysis", (route) => route.fulfill({ json: {
    current_score: 24, analyzed_to: 0, action: "OBSERVE",
    last_event_seq: 1, analysis_result: completedResult(24),
  } }));
  await context.routeWebSocket(/\/ws\/audio\?/, (socket) => socket.onMessage(() => {}));
  await context.addInitScript(() => {
    class TestEvents extends EventTarget {
      onopen: (() => void) | null = null;
      onerror: (() => void) | null = null;
      constructor() {
        super();
        (window as any).__testAnalysisEvents = this;
        queueMicrotask(() => this.onopen?.());
      }
      close() { (window as any).__testAnalysisEvents = null; }
    }
    (window as any).EventSource = TestEvents;
  });
});

async function publish(page: Page, type: string, data: Record<string, unknown>) {
  await expect.poll(() => page.evaluate(() => !!(window as any).__testAnalysisEvents)).toBe(true);
  await page.evaluate(({ type, data }) => (window as any).__testAnalysisEvents.dispatchEvent(
    new MessageEvent(type, { data: JSON.stringify(data) }),
  ), { type, data });
}

test("audio reconnects keep the warning fixed until the connection stays healthy", async ({ page, context }) => {
  await page.clock.install();
  const sockets: WebSocketRoute[] = [];
  const sending = new Set<WebSocketRoute>();
  await context.routeWebSocket(/\/ws\/audio\?/, (socket) => {
    sockets.push(socket);
    socket.onMessage(() => sending.add(socket));
  });
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect.poll(() => sending.size).toBe(1);
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  const warning = page.locator(".watch-warn");
  await expect(warning).toHaveCount(0);
  sockets[0].close({ code: 1011, reason: "STT unavailable" });
  await expect(warning).toBeVisible();

  for (let attempt = 1; attempt <= 2; attempt++) {
    await page.clock.runFor(500);
    await expect.poll(() => sockets.length).toBe(attempt + 1);
    await expect.poll(() => sending.has(sockets[attempt])).toBe(true);
    await page.clock.runFor(2000);
    await expect(warning).toBeVisible();
    await expect(page.getByTestId("analysis-connection")).toBeVisible();
    sockets[attempt].close({ code: 1011, reason: "STT unavailable" });
    await expect(warning).toBeVisible();
  }

  await page.clock.runFor(500);
  await expect.poll(() => sockets.length).toBe(4);
  await expect.poll(() => sending.has(sockets[3])).toBe(true);
  await page.clock.runFor(2900);
  await expect(warning).toBeVisible();
  await page.clock.runFor(200);
  await expect(warning).toHaveCount(0);
  await expect(page.getByTestId("analysis-connection")).toHaveCount(0);
});

test("another analysis disconnect resets the warning recovery delay", async ({ page }) => {
  await page.clock.install();
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByTestId("risk-chart-point")).toBeVisible();
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  const warning = page.locator(".watch-warn");
  await page.evaluate(() => (window as any).__testAnalysisEvents.onerror());
  await expect(warning).toBeVisible();
  await page.evaluate(() => (window as any).__testAnalysisEvents.onopen());
  await page.clock.runFor(2000);
  await expect(warning).toBeVisible();
  await page.evaluate(() => (window as any).__testAnalysisEvents.onerror());
  await page.clock.runFor(2000);
  await expect(warning).toBeVisible();
  await page.evaluate(() => (window as any).__testAnalysisEvents.onopen());
  await page.clock.runFor(2900);
  await expect(warning).toBeVisible();
  await page.clock.runFor(200);
  await expect(warning).toHaveCount(0);
});

test("risk timeline advances between delayed responses without inventing samples and breaks after a stall", async ({ page, context }) => {
  await page.clock.install();
  let requests = 0;
  let pending: Route | undefined;
  await context.route("**/api/analysis/calls/live-analysis", (route) => {
    requests++;
    if (requests > 1) { pending = route; return; }
    return route.fulfill({ json: { current_score: 24, analyzed_to: 1 } });
  });
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const timeline = page.getByTestId("risk-timeline");
  const point = page.getByTestId("risk-chart-point");
  await expect(point).toHaveAttribute("data-score", "24");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  await page.clock.runFor(1500);
  await expect.poll(() => !!pending).toBe(true);
  const sampleCount = await timeline.getAttribute("data-samples");
  let previousX = Number(await point.getAttribute("cx"));
  // 1.5초 조회 응답이 오지 않는 동안에도 0.2초마다 진행한다. 실제 이력은 늘리지 않는다.
  for (let i = 0; i < 4; i++) {
    await page.clock.runFor(200);
    const currentX = Number(await point.getAttribute("cx"));
    expect(currentX).toBeGreaterThan(previousX);
    previousX = currentX;
    await expect(timeline).toHaveAttribute("data-samples", sampleCount!);
    await expect(point).toHaveAttribute("data-score", "24");
  }
  // 응답이 장시간 멈추면 연장을 멈추고, 재개된 응답과는 구간을 분리한다.
  await page.clock.runFor(5000);
  const stoppedX = await point.getAttribute("cx");
  await page.clock.runFor(1000);
  await expect(point).toHaveAttribute("cx", stoppedX!);
  expect(requests).toBe(2);
  await pending!.fulfill({ json: { current_score: 38, analyzed_to: 2 } });
  await expect(point).toHaveAttribute("data-score", "38");
  await expect(page.getByTestId("risk-chart-segment")).toHaveCount(2);
  await timeline.focus();
  await timeline.press("Home");
  await expect(timeline).toContainText("수신 시각");
  await expect(timeline).toContainText("24점");
  const selectedCaption = await timeline.locator("figcaption").textContent();
  await page.clock.runFor(200);
  await expect(timeline.locator("figcaption")).toHaveText(selectedCaption!);
  await timeline.press("End");
  await expect(timeline).toContainText("38점");
});

test("risk timeline grows its time axis continuously across ten seconds", async ({ page }) => {
  await page.clock.install();
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByTestId("risk-chart-point")).toHaveAttribute("data-score", "24");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  const endLabel = page.locator(".risk-chart-time").last();
  const endSeconds = async () => {
    const [minutes, seconds] = (await endLabel.textContent())!.split(":").map(Number);
    return minutes * 60 + seconds;
  };
  const initialEnd = await endSeconds();
  let previousEnd = initialEnd;
  for (let i = 0; i < 12; i++) {
    await page.clock.runFor(1000);
    const currentEnd = await endSeconds();
    expect(currentEnd).toBeGreaterThanOrEqual(previousEnd);
    expect(currentEnd - previousEnd).toBeLessThanOrEqual(1);
    previousEnd = currentEnd;
  }
  expect(previousEnd).toBeGreaterThan(initialEnd);
});

test("risk timeline stops extending after a failed poll and an SSE disconnect", async ({ page, context }) => {
  await page.clock.install();
  let fail = false;
  let hold = false;
  await context.route("**/api/analysis/calls/live-analysis", (route) => {
    if (hold) return;
    return fail ? route.fulfill({ status: 503, json: {} })
      : route.fulfill({ json: { current_score: 24, analyzed_to: 1 } });
  });
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const timeline = page.getByTestId("risk-timeline");
  const point = page.getByTestId("risk-chart-point");
  await expect(point).toHaveAttribute("data-score", "24");
  await page.clock.pauseAt((await page.evaluate(() => Date.now())) + 100);
  fail = true;
  await page.clock.runFor(1500);
  await expect(timeline).toContainText("수신 시각");
  const stoppedX = await point.getAttribute("cx");
  await page.clock.runFor(500);
  await expect(point).toHaveAttribute("cx", stoppedX!);
  fail = false;
  await page.clock.runFor(1500);
  await expect(timeline).toContainText("최근 점수 유지");
  await expect(page.getByTestId("risk-chart-segment")).toHaveCount(2);
  // 새로 수신한 점수의 이동과 표시용 시간 진행을 구분하기 위해 이후 응답은 보류한다.
  hold = true;
  await page.evaluate(() => (window as any).__testAnalysisEvents.onerror());
  await expect(timeline).toContainText("수신 시각");
  const disconnectedX = await point.getAttribute("cx");
  await page.clock.runFor(500);
  await expect(point).toHaveAttribute("cx", disconnectedX!);
});

test("unified header switches screens without replacing the call, camera, audio or analysis session", async ({ page, context }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await join(page, "나");
  await expect(page.getByRole("tablist", { name: "통화 화면 보기", exact: true })).toHaveCount(1);
  await expect(page.getByRole("tablist").getByRole("tab")).toHaveText(["audio-test 회의실", "실시간 위험도", "AI 분석"]);
  const other = await context.newPage();
  await join(other, "상대방");
  await expect(page.getByTestId("status")).toHaveText("통화 중");
  await page.getByRole("button", { name: "카메라 켜기", exact: true }).click();
  await expect(page.locator(".person[data-video='on'] video")).toHaveCount(1);
  await page.evaluate(() => {
    (window as any).__preserved = {
      client: (window as any).__call,
      source: (window as any).__testAnalysisEvents,
      video: document.querySelector("video"), audio: document.querySelector("audio"),
      capture: (window as any).__testCapture,
      camera: (window as any).__testVideoCapture,
    };
  });
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByTestId("people")).toBeHidden();
  await expect(page.getByRole("heading", { name: "ScamShield", exact: true })).toBeVisible();
  await expect(page.getByRole("heading", { name: "ScamShield", exact: true }).locator("img")).toHaveAttribute("src", "/logo.png");
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveAttribute("aria-valuenow", "24");
  await expect(page.getByTestId("analysis-verdict")).toBeVisible();
  await expect(page.getByTestId("analysis-verdict")).toHaveAttribute("data-state", "safe");
  await expect(page.getByTestId("analysis-verdict")).toContainText("안전해요");
  const summary = await page.locator(".risk-current").boundingBox();
  const graph = await page.locator(".risk-trend").boundingBox();
  expect(summary!.x + summary!.width).toBeLessThan(graph!.x);
  expect(summary!.width).toBeLessThan(graph!.width);
  await publish(page, "utterance", { eventSeq: 1, seq: 1, kind: "SPEECH", trackId: "participant-2", text: "계좌를 확인해 주세요." });
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(page.getByTestId("risk-timeline")).toBeHidden();
  await expect(page.getByTestId("transcript")).toContainText("계좌를 확인해 주세요.");
  await expect(page.getByTestId("analysis-verdict")).toBeHidden();
  await expect(page.locator("#analysis-findings")).toContainText("현재까지 감지된 위험이 없습니다.");
  await expect(page.getByRole("heading", { name: "실시간 통화 내용", exact: true })).toBeVisible();
  await expect(page.locator("#line-1 .transcript-avatar")).toHaveText("상");
  await expect(page.locator(".live-analysis-details")).toHaveCSS("transform", "none");
  const ai = await page.locator("#analysis-findings").boundingBox();
  const stt = await page.getByTestId("transcript").boundingBox();
  expect(ai!.x + ai!.width).toBeLessThan(stt!.x);
  expect(ai!.y).toEqual(stt!.y);
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(page.getByTestId("risk-timeline")).toBeVisible();
  await expect(page.getByTestId("transcript")).toBeHidden();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).press("ArrowRight");
  await expect(page.getByRole("tab", { name: "AI 분석", exact: true })).toBeFocused();
  await expect(page.getByRole("tab", { name: "AI 분석", exact: true })).toHaveAttribute("aria-selected", "true");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).press("ArrowLeft");
  await expect(page.getByRole("tab", { name: "실시간 위험도", exact: true })).toBeFocused();
  await expect(page.getByTestId("risk-timeline")).toBeVisible();
  await page.getByRole("button", { name: "음소거", exact: true }).click();
  await page.getByRole("tab", { name: "audio-test 회의실", exact: true }).click();
  await expect(page.getByTestId("people")).toBeVisible();
  expect(await page.evaluate(() => {
    const saved = (window as any).__preserved;
    return saved.client === (window as any).__call && saved.source === (window as any).__testAnalysisEvents
      && saved.video === document.querySelector("video") && saved.audio === document.querySelector("audio")
      && [saved.capture, saved.camera].every((stream) => stream.getTracks().every((track: MediaStreamTrack) => track.readyState === "live"));
  })).toBe(true);
  await expect(page.getByRole("button", { name: "음소거 해제", exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "카메라 끄기", exact: true })).toBeVisible();
});

test("warning keeps focus and opens the risk view through its result button", async ({ page }) => {
  await join(page, "나");
  const mute = page.getByRole("button", { name: "음소거", exact: true });
  await mute.focus();
  await publish(page, "warning", { eventSeq: 1, level: "WARN", score: 87, reason: "송금을 요구하고 있어요.", evidenceSeqs: [] });
  await expect(page.getByRole("tab", { name: "AI 분석", exact: true })).toHaveAttribute("data-unread", "true");
  const banner = page.getByTestId("call-risk-banner");
  await expect(banner).toBeVisible();
  await expect(mute).toBeFocused();
  await expect(banner).toHaveCSS("animation-name", "call-risk-breathe");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(banner).toHaveCSS("animation-name", "none");
  await banner.getByRole("button", { name: "실시간 분석 결과 보기", exact: true }).click();
  await expect(banner).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "실시간 위험도", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(page.locator(".meeting-toolbar .analysis-toggle")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "실시간 위험도", exact: true })).toBeFocused();
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveAttribute("aria-valuenow", "87");
  await expect(page.getByTestId("analysis-verdict")).toBeVisible();
  await expect(page.getByTestId("analysis-verdict")).toHaveAttribute("data-state", "danger");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(page.getByTestId("analysis-reason")).toContainText("송금을 요구하고 있어요.");
  await expect(page.getByRole("tab", { name: "AI 분석", exact: true })).not.toHaveAttribute("data-unread");
  await expect(page.getByTestId("analysis-verdict")).toBeHidden();
  await publish(page, "warning", { eventSeq: 2, level: "WARN", score: 95, reason: "새 위험 정황", evidenceSeqs: [] });
  await expect(page.getByTestId("analysis-reason")).toContainText("새 위험 정황");
  await expect(banner).toHaveCount(0);
});

test("AI warning gauge follows the score and fits desktop and mobile screens", async ({ page }) => {
  await join(page, "나");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  const meter = page.getByRole("meter", { name: "AI 분석 위험도" });
  const fill = page.locator(".analysis-risk-meter-fill");
  for (const [index, score] of [0, 45, 100].entries()) {
    await publish(page, "warning", { eventSeq: index + 2, level: "SUSPECT", score, evidenceSeqs: [] });
    await expect(meter).toHaveAttribute("aria-valuenow", String(score));
    await expect(fill).toHaveCSS("transform", `matrix(${score / 100}, 0, 0, 1, 0, 0)`);
  }
  await expect(fill).toHaveCSS("background-color", "rgb(239, 189, 112)");
  await publish(page, "warning", { eventSeq: 5, level: "WARN", score: 45, evidenceSeqs: [], reason: "계좌 이체를 요구하고 있어요." });
  await page.getByTestId("call-risk-banner").getByRole("button", { name: "위험 알림 닫기" }).click();
  await expect(fill).toHaveCSS("background-color", "rgb(255, 150, 135)");
  await expect(fill).toHaveCSS("transform", "matrix(0.45, 0, 0, 1, 0, 0)");
  const warning = page.getByTestId("analysis-alert");
  await expect(warning).toContainText("사기 위험이 높아요");
  await expect(warning).toContainText("45 / 100");
  await expect(page.getByTestId("analysis-progress")).not.toContainText("발화");
  for (const [width, height] of [[1440, 900], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    await expect(meter).toBeInViewport({ ratio: 1 });
    expect(await warning.evaluate((element) => element.scrollWidth <= element.clientWidth)).toBe(true);
    await warning.screenshot({ path: `test-results/analysis-warning-gauge-${width}.png`, animations: "disabled" });
  }
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(fill).toHaveCSS("transition-duration", "0s");
});

test("risk and result screens fit the viewport without a page or stage scrollbar", async ({ page }) => {
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await publish(page, "utterance", { eventSeq: 1, seq: 1, kind: "SPEECH", trackId: "participant-1", text: "실시간 대화 기록입니다." });
  for (const [width, height] of [[1920, 1080], [1440, 900], [1280, 720], [900, 600], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    for (const results of [false, true]) {
      if (results) await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
      await expect(page.getByRole("heading", { name: "ScamShield", exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("button", { name: "통화 나가기", exact: true })).toBeInViewport({ ratio: 1 });
      await expect(page.getByRole("switch", { name: "실시간 보호", exact: true })).toBeInViewport({ ratio: 1 });
      await expect(results ? page.getByTestId("transcript") : page.getByTestId("risk-timeline")).toBeInViewport({ ratio: 1 });
      if (!results) await expect(page.getByTestId("analysis-verdict")).toBeInViewport({ ratio: 1 });
      expect(await page.evaluate(() => {
        const stage = document.querySelector(".meeting-stage")!;
        return { width: document.documentElement.scrollWidth, height: document.documentElement.scrollHeight,
          stageOverflow: stage.scrollHeight - stage.clientHeight };
      })).toEqual({ width, height, stageOverflow: 0 });
      await page.screenshot({ path: `test-results/live-${results ? "results" : "risk"}-${width}.png` });
      if (results) await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
    }
  }
});

test("protection switch stops and restarts analysis while capture remains live", async ({ page, context }) => {
  let score: number | null = null;
  await context.route("**/api/analysis/calls/live-analysis", (route) => route.fulfill({ json: {
    current_score: score, analyzed_to: 0, last_event_seq: score === null ? 0 : 1,
    analysis_result: score === null ? null : completedResult(score),
  } }));
  await join(page, "나");
  await page.getByRole("button", { name: "카메라 켜기", exact: true }).click();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const verdict = page.getByTestId("analysis-verdict");
  await expect(verdict).toHaveAttribute("data-state", "pending");
  await expect(verdict).not.toContainText("안전해요");
  const toggle = page.getByRole("switch", { name: "실시간 보호", exact: true });
  expect(await toggle.evaluate((element) => !!element.closest(".meeting-toolbar"))).toBe(true);
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  await expect(verdict).toContainText("분석이 꺼져 있어요");
  expect(await page.evaluate(() => (window as any).__testAnalysisEvents === null)).toBe(true);
  expect(await page.evaluate(() => [(window as any).__testCapture, (window as any).__testVideoCapture]
    .every((stream) => stream.getTracks().every((track: MediaStreamTrack) => track.readyState === "live")))).toBe(true);
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(page.locator("#analysis-findings")).toContainText("실시간 보호를 켜면 분석 결과가 표시됩니다.");
  await expect(page.locator(".transcript-empty svg")).toHaveCount(0);
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  score = 12;
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "true");
  await expect(verdict).toHaveAttribute("data-state", "safe");
  await page.evaluate(() => (window as any).__testAnalysisEvents.onerror());
  await expect(verdict).toHaveAttribute("data-state", "pending");
  await expect(verdict).toContainText("분석 연결 확인 중");
  await page.evaluate(() => (window as any).__testAnalysisEvents.onopen());
  await expect(verdict).toHaveAttribute("data-state", "safe");
  await page.getByRole("tab", { name: "audio-test 회의실", exact: true }).click();
  await expect(toggle).toBeVisible();
  await toggle.click();
  await expect(toggle).toHaveAttribute("aria-checked", "false");
  expect(await page.evaluate(() => (window as any).__testAnalysisEvents === null)).toBe(true);
  await expect(page.getByRole("button", { name: "카메라 끄기", exact: true })).toBeVisible();
});

test("verdict ring follows the risk score while wave amplitude changes and text stays still", async ({ page }) => {
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const ring = page.locator(".verdict-ring-fill");
  await expect(ring).toHaveCSS("animation-name", "none");
  await expect(ring).toHaveCSS("stroke-dashoffset", "76px");
  await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveText("24%");
  for (const selector of [".verdict-wave path"]) {
    expect(await page.locator(selector).first().evaluate((element) => {
      const animation = element.getAnimations()[0];
      animation.pause();
      animation.currentTime = 0;
      const first = getComputedStyle(element).transform;
      animation.currentTime = 1250;
      const second = getComputedStyle(element).transform;
      animation.play();
      return first !== second;
    })).toBe(true);
  }
  await expect(page.locator(".verdict-copy")).toHaveCSS("transform", "none");
  await expect(page.locator(".verdict-copy")).not.toContainText("현재 통화는");
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(page.locator(".verdict-ring-fill")).toHaveCSS("animation-name", "none");
  await expect(ring).toHaveCSS("transition-duration", "0s");
  await expect(page.locator(".verdict-wave path").first()).toHaveCSS("animation-name", "none");
  for (const [index, score] of [0, 45, 100].entries()) {
    await publish(page, "warning", { eventSeq: index + 2, level: "WARN", score, evidenceSeqs: [] });
    await expect(ring).toHaveCSS("stroke-dashoffset", `${100 - score}px`);
    await expect(ring).toHaveCSS("opacity", score === 0 ? "0" : "1");
    await expect(page.getByRole("meter", { name: "통화 위험도" })).toHaveText(`${score}%`);
  }
});

test("risk chart marks newly detected tactics and shows their events on hover", async ({ page }) => {
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await publish(page, "utterance", { eventSeq: 1, seq: 1, kind: "SPEECH", trackId: "participant-2", text: "안전계좌로 송금하세요." });
  await publish(page, "warning", { eventSeq: 2, level: "WARN", score: 86, reason: "송금 요구", evidenceSeqs: [1],
    findings: [{ code: "F1", name: "자산 넘기기", points: 40, reason: "송금 요구", evidenceSeqs: [1] }] });
  const marker = page.getByTestId("risk-chart-marker");
  // 점수는 3초 동안 사선으로 오르고, 다 오른 뒤 표시점이 찍힌다.
  await expect(marker).toHaveCount(0);
  await expect(page.locator(".risk-chart-line").last()).toHaveAttribute("d", /L/);
  await expect(marker).toHaveCount(1, { timeout: 6000 });
  await expect(marker).toHaveAttribute("data-level", "danger");
  await expect(page.getByTestId("risk-events")).toHaveCount(0);
  const box = (await marker.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2 + 6, box.y + box.height / 2);
  const events = page.getByTestId("risk-events");
  await expect(events).toContainText("“안전계좌로 송금하세요.”");
  await expect(events).toContainText("자산 넘기기");
  await page.mouse.move(1, 1);
  await expect(events).toHaveCount(0);
});
