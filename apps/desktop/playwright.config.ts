import { defineConfig, devices } from "@playwright/test";

// 1420은 개발 서버와 Tauri 앱이 쓴다. E2E는 빌드한 결과물을 다른 포트에서 연다.
const url = "http://127.0.0.1:4317";

export default defineConfig({
  testDir: "./e2e",
  // 흔들리는 테스트를 재시도로 덮지 않는다.
  retries: 0,
  reporter: [["list"], ["html", { open: "never" }]],
  use: {
    baseURL: url,
    // 누를 수 없는 요소가 있으면 전체 제한 시간까지 가지 않고 그 요소를 짚어 실패한다.
    actionTimeout: 10_000,
    trace: "retain-on-failure",
    screenshot: "only-on-failure",
  },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1440, height: 900 } } }],
  webServer: {
    command: "pnpm exec vite preview --host 127.0.0.1 --port 4317 --strictPort",
    url,
    // 다른 폴더에서 띄운 앱을 검사하고 통과하는 일을 막는다.
    reuseExistingServer: false,
  },
});
