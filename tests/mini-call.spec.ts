import { test, expect, type Page } from "@playwright/test";
import { setup, join } from "./helpers/call";

test.beforeEach(async ({ context }) => {
  await setup(context, 0);
  await context.route("**/api/analysis/calls", (route) => route.fulfill({ json: {
    callId: "mini-call", token: "test-only", expiresInSeconds: 3600,
  } }));
  await context.route("**/api/analysis/calls/mini-call", (route) => route.fulfill({ json: { current_score: 24, analyzed_to: 0 } }));
  await context.routeWebSocket(/\/ws\/audio\?/, (socket) => socket.onMessage(() => {}));
  await context.addInitScript(() => {
    class TestEvents extends EventTarget {
      onopen: (() => void) | null = null;
      constructor() { super(); queueMicrotask(() => this.onopen?.()); }
      close() {}
    }
    (window as any).EventSource = TestEvents;
  });
});

const volume = (page: Page, value: number) => page.evaluate((value) => {
  (window as any).__testCaptureGain.gain.value = value;
}, value);

test("mini call follows new sustained speech, ignores short sounds and retains the last speaker during silence", async ({ page, context }) => {
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대방");
  await expect(page.getByTestId("status")).toHaveText("통화 중");
  const mini = page.getByTestId("mini-call");
  await expect(mini).toBeHidden();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(mini).toBeVisible();
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  await expect(mini.locator(".mini-call-header")).not.toContainText(/통화 미리보기|최근 발화자|말하는 중/);
  await volume(page, 0.1);
  await expect(mini).toHaveAttribute("data-participant", "participant-1");
  await volume(other, 0.1);
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  // 두 사람의 소리가 계속 나도 시작 시각이 바뀌지 않으므로 카드가 왕복하지 않는다.
  await expect(page.getByTestId("person-participant-1")).toHaveAttribute("data-speaking", "true");
  await expect(page.getByTestId("person-participant-2")).toHaveAttribute("data-speaking", "true");
  await page.waitForTimeout(1000);
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  await volume(other, 0);
  await expect(mini).not.toHaveAttribute("data-speaking");
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  await expect(mini.locator(".mini-call-header")).not.toContainText(/최근 발화자|말하는 중/);
  await volume(page, 0);
  await expect(page.getByTestId("person-participant-1")).not.toHaveAttribute("data-speaking");
  await page.evaluate(async () => {
    (window as any).__testCaptureGain.gain.value = 0.1;
    await new Promise((resolve) => setTimeout(resolve, 80));
    (window as any).__testCaptureGain.gain.value = 0;
  });
  await page.waitForTimeout(500);
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  await volume(page, 0.1);
  await expect(mini).toHaveAttribute("data-participant", "participant-1");
  await page.getByRole("button", { name: "음소거", exact: true }).click();
  await expect(mini).not.toHaveAttribute("data-speaking");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(mini).toBeVisible();
  await page.getByRole("switch", { name: "실시간 보호", exact: true }).click();
  await expect(mini).toBeVisible();
  await volume(other, 0.1);
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  await other.getByRole("button", { name: "통화 나가기" }).click();
  await expect(mini).toHaveAttribute("data-participant", "participant-1");
  await expect(mini).toContainText("나 (나)");
  await page.getByRole("button", { name: "통화 나가기" }).click();
  await expect(mini).toHaveCount(0);
});

test("mini call reuses local and remote camera streams without replacing capture, call, or audio", async ({ page, context }) => {
  await join(page, "나");
  const other = await context.newPage();
  await join(other, "상대방");
  await expect(page.getByTestId("status")).toHaveText("통화 중");
  await page.getByRole("button", { name: "카메라 켜기", exact: true }).click();
  await other.getByRole("button", { name: "카메라 켜기", exact: true }).click();
  await expect(page.locator(".person[data-video='on']")).toHaveCount(2);
  await volume(page, 0.1);
  await page.evaluate(() => {
    (window as any).__preservedMini = {
      call: (window as any).__call, mic: (window as any).__testCapture,
      camera: (window as any).__testVideoCapture, audio: document.querySelector("audio"),
      video: document.querySelector(".person video"),
    };
  });
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const mini = page.getByTestId("mini-call");
  await expect(mini).toHaveAttribute("data-participant", "participant-1");
  await expect(mini.locator("video")).toBeVisible();
  expect(await mini.locator("video").evaluate((video: HTMLVideoElement) => video.muted && video.srcObject === (window as any).__testVideoCapture)).toBe(true);
  await mini.getByRole("button", { name: "미니 통화 접기", exact: true }).click();
  await expect(mini.locator("video")).toHaveCount(0);
  expect(await page.evaluate(() => (window as any).__testVideoCapture.getTracks().every((track: MediaStreamTrack) => track.readyState === "live"))).toBe(true);
  await mini.getByRole("button", { name: "미니 통화 펼치기", exact: true }).click();
  await expect(mini.locator("video")).toBeVisible();
  await volume(other, 0.1);
  await expect(mini).toHaveAttribute("data-participant", "participant-2");
  expect(await mini.locator("video").evaluate((video: HTMLVideoElement) => {
    const galleryVideo = document.querySelector("#participant-participant-2 video") as HTMLVideoElement;
    return video.muted && video.srcObject === galleryVideo.srcObject;
  })).toBe(true);
  await other.getByRole("button", { name: "카메라 끄기", exact: true }).click();
  await expect(mini.locator("video")).toHaveCount(0);
  await expect(mini.locator(".mini-call-avatar")).toHaveText("상");
  await other.getByRole("button", { name: "카메라 켜기", exact: true }).click();
  await expect(mini.locator("video")).toBeVisible();
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(mini.locator("video")).toBeVisible();
  await mini.getByRole("button", { name: "상대방 카드 · 회의실로 돌아가기", exact: true }).click();
  await expect(mini).toBeHidden();
  await expect(mini.locator("video")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "audio-test 회의실", exact: true })).toBeFocused();
  expect(await page.evaluate(() => {
    const saved = (window as any).__preservedMini;
    return saved.call === (window as any).__call && saved.mic === (window as any).__testCapture
      && saved.camera === (window as any).__testVideoCapture && saved.audio === document.querySelector("audio")
      && saved.video === document.querySelector(".person video")
      && [saved.mic, saved.camera].every((stream: MediaStream) => stream.getTracks().every((track) => track.readyState === "live"));
  })).toBe(true);
});

test("mini call moves by drag or keyboard, remembers its state, and fits small viewports", async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  await join(page, "나");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const mini = page.getByTestId("mini-call");
  const handle = mini.getByRole("button", { name: "미니 통화창 이동", exact: true });
  await expect(mini).toHaveCSS("transform", "none");
  const defaultBox = (await mini.boundingBox())!;
  await page.getByRole("button", { name: "채팅 열기", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "채팅", exact: true })).toBeVisible();
  const chatBox = (await page.locator(".chat-window").boundingBox())!;
  const aboveChat = (await mini.boundingBox())!;
  expect(aboveChat.y + aboveChat.height).toBeLessThan(chatBox.y);
  await page.getByRole("dialog", { name: "채팅", exact: true }).getByRole("button", { name: "채팅 닫기", exact: true }).click();
  expect((await mini.boundingBox())!.y).toBeCloseTo(defaultBox.y, 0);
  const initial = (await mini.boundingBox())!;
  const drag = (await handle.boundingBox())!;
  await page.mouse.move(drag.x + drag.width / 2, drag.y + drag.height / 2);
  await page.mouse.down();
  await page.mouse.move(drag.x + drag.width / 2 - 300, drag.y + drag.height / 2 - 120, { steps: 8 });
  await page.mouse.up();
  const moved = (await mini.boundingBox())!;
  expect(moved.x).toBeCloseTo(initial.x - 300, 0);
  expect(moved.y).toBeCloseTo(initial.y - 120, 0);
  await handle.press("ArrowLeft");
  expect((await mini.boundingBox())!.x).toBeCloseTo(moved.x - 16, 0);
  await mini.getByRole("button", { name: "미니 통화 접기", exact: true }).click();
  await expect(mini).toHaveAttribute("data-collapsed", "true");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(mini).toHaveAttribute("data-collapsed", "true");
  await page.getByRole("tab", { name: "audio-test 회의실", exact: true }).click();
  await expect(mini).toBeHidden();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(mini).toHaveAttribute("data-collapsed", "true");
  await mini.getByRole("button", { name: "미니 통화 펼치기", exact: true }).click();
  for (const [width, height] of [[1920, 1080], [900, 600], [390, 844], [320, 640]]) {
    await page.setViewportSize({ width, height });
    const area = (await page.locator(".meeting-stage-area").boundingBox())!;
    await expect.poll(async () => {
      const box = (await mini.boundingBox())!;
      return box.x >= area.x && box.y >= area.y && box.x + box.width <= area.x + area.width && box.y + box.height <= area.y + area.height;
    }).toBe(true);
    await expect(mini.getByRole("button", { name: "미니 통화 닫기", exact: true })).toBeInViewport({ ratio: 1 });
    await expect(page.getByRole("button", { name: "통화 나가기" })).toBeInViewport({ ratio: 1 });
    await page.screenshot({ path: `test-results/mini-call-${width}.png` });
  }
});

test("closing the mini window keeps the analysis and capture alive until reentering from the room", async ({ page }) => {
  await join(page, "김민수");
  await page.getByRole("button", { name: "카메라 켜기", exact: true }).click();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  const mini = page.getByTestId("mini-call");
  await expect(mini.locator("video")).toBeVisible();
  await mini.getByRole("button", { name: "미니 통화 닫기", exact: true }).click();
  await expect(mini).toBeHidden();
  await expect(mini.locator("video")).toHaveCount(0);
  await expect(page.getByRole("tab", { name: "실시간 위험도", exact: true })).toBeFocused();
  await expect(page.getByTestId("risk-timeline")).toBeVisible();
  expect(await page.evaluate(() => [(window as any).__testCapture, (window as any).__testVideoCapture]
    .every((stream: MediaStream) => stream.getTracks().every((track) => track.readyState === "live")))).toBe(true);
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  await expect(mini).toBeHidden();
  await page.getByRole("tab", { name: "audio-test 회의실", exact: true }).click();
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  await expect(mini.locator("video")).toBeVisible();
  await mini.getByRole("button", { name: "김민수 카드 · 회의실로 돌아가기", exact: true }).press("Enter");
  await expect(page.getByRole("tab", { name: "audio-test 회의실", exact: true })).toHaveAttribute("aria-selected", "true");
  await expect(mini).toBeHidden();
});

test("view transitions animate without remounting the call and respect reduced motion", async ({ page }) => {
  await join(page, "김민수");
  const animationName = (selector: string) => page.locator(selector).evaluate((element) => getComputedStyle(element).animationName);
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  expect(await animationName(".risk-section")).toBe("call-view-enter");
  expect(await animationName(".mini-call")).toBe("mini-call-enter");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  expect(await animationName(".live-analysis-details")).toBe("call-view-enter");
  await page.getByTestId("mini-call").getByRole("button", { name: "김민수 카드 · 회의실로 돌아가기", exact: true }).click();
  expect(await animationName(".gallery-viewport")).toBe("call-view-enter");
  await page.emulateMedia({ reducedMotion: "reduce" });
  expect(await animationName(".gallery-viewport")).toBe("none");
  await page.getByRole("tab", { name: "실시간 위험도", exact: true }).click();
  expect(await animationName(".risk-section")).toBe("none");
  expect(await animationName(".mini-call")).toBe("none");
  await page.getByRole("tab", { name: "AI 분석", exact: true }).click();
  expect(await animationName(".live-analysis-details")).toBe("none");
});
