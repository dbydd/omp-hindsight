/**
 * omp 扩展入口：Hindsight 记忆插件的装配点。
 *
 * 工厂每个会话（含子代理）都会跑一次；这里注册的都是无状态能力，运行时单例、状态条
 * 与自动注入只在 `session_start` 由 lifecycle 装配，且只对主会话生效。
 */

import type { ExtensionAPI } from "@oh-my-pi/pi-coding-agent";
import { createLifecycleHost, registerLifecycle } from "./plugin/lifecycle.ts";
import { recallInline, setRecallLogger } from "./plugin/recall.ts";
import { createRecallService } from "./plugin/recall-service.ts";
import { registerHindsightTool, registerRetainNudge } from "./plugin/tool.ts";
import { registerMessageRenderer, registerUi } from "./plugin/ui/index.ts";
import { registerHindsightUrls } from "./plugin/url.ts";

export default function ompHindsight(pi: ExtensionAPI): void {
  setRecallLogger(pi.logger);
  const recall = createRecallService(pi, recallInline);
  // Protocol handlers are process-wide; pi also installs the native read query rewrite.
  registerHindsightUrls(pi);
  registerHindsightTool(pi, recall);
  registerRetainNudge(pi);
  registerMessageRenderer(pi);
  registerLifecycle(pi, recall);
  registerUi(pi, createLifecycleHost(pi));
}
