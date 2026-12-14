import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests",
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:4174",
    // 개인정보 동의 팝업은 이미 동의한 상태로 시작한다
    storageState: {
      cookies: [],
      origins: [{ origin: "http://127.0.0.1:4174", localStorage: [{ name: "scamshield.consent.v4", value: "test" }] }],
    },
    launchOptions: { args: ["--autoplay-policy=no-user-gesture-required"] },
  },
  webServer: {
    command: "npm run dev -- --host 127.0.0.1 --port 4174 --strictPort",
    url: "http://127.0.0.1:4174",
    reuseExistingServer: !process.env.CI,
  },
});
