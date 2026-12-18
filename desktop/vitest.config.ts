import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    // Windows 上真实 WAV 读写和 TS 转译并发时会间歇超时。限制并发，保留用例隔离和全局默认时限。
    maxWorkers: process.platform === "win32" ? 2 : undefined,
  },
});
