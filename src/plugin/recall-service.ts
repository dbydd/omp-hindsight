/**
 * 召回协调：判一次该不该召回、走原生任务还是内联引擎，然后把派发结果原样交回。
 * 没有准入队列、并发槽位、冷却或重投；子代理的终稿由宿主原生任务结果送达。
 */

import { randomUUID } from "node:crypto";
import type { CustomMessagePayload, ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { PassiveTrigger } from "../../ssot/spec.ts";
import type { BankConfig } from "../core/types.ts";
import {
  DispatchFault,
  installForkHooks,
  isRecallSubagent,
  launchRecallSubagent,
  ownerSession,
} from "./recall-host.ts";
import { RECALL_HANDLE_MESSAGE_TYPE } from "./recall.ts";
import { runtimeFor, type HindsightPluginRuntime } from "./runtime.ts";

export type RecallTrigger = PassiveTrigger | "explicit";

export interface RecallRequest {
  readonly trigger: RecallTrigger;
  readonly query: string;
  readonly banks: readonly BankConfig[];
  readonly anchorId: string | null;
  readonly signal?: AbortSignal;
}

export type RecallDispatch =
  | { readonly kind: "agent"; readonly disposition: "started"; readonly requestId: string; readonly agentId: string; readonly jobId?: string }
  | {
      readonly kind: "inline";
      readonly engine: "programmatic" | "judge";
      readonly message?: CustomMessagePayload;
      readonly reached: readonly string[];
      readonly failed: readonly string[];
      readonly reason?: string;
    }
  | { readonly kind: "skipped" | "error"; readonly code: string; readonly reason: string };

export interface RecallService {
  request(ctx: ExtensionContext, runtime: HindsightPluginRuntime, req: RecallRequest): Promise<RecallDispatch>;
  retire(sessionId: string): void;
}

export type InlineRecallFn = (
  ctx: ExtensionContext,
  runtime: HindsightPluginRuntime,
  req: RecallRequest,
  engine: "programmatic" | "judge",
) => Promise<Extract<RecallDispatch, { kind: "inline" }>>;

const skipped = (code: string, reason: string): RecallDispatch => ({ kind: "skipped", code, reason });

export function createRecallService(pi: ExtensionAPI, inline: InlineRecallFn): RecallService {
  const pending = installForkHooks(pi);
  /** sessionId → 已触发过的压缩边界：同一压缩最多召回一次。 */
  const lastCompactKey = new Map<string, string>();
  const retire = (sessionId: string) => {
    lastCompactKey.delete(sessionId);
    lastCompactKey.delete(sessionId.replace(/^session:/, ""));
  };
  const retireCaller = (_event: unknown, ctx: ExtensionContext) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (sessionId !== undefined) retire(sessionId);
  };
  pi.on("session_shutdown", retireCaller);
  pi.on("session_clear", retireCaller);
  pi.on("session_switch", retireCaller);

  function postHandle(ctx: ExtensionContext, dispatch: Extract<RecallDispatch, { kind: "agent" }>, req: RecallRequest) {
    const agent = `agent://${dispatch.agentId}`;
    const job = dispatch.jobId === undefined ? "" : ` · proc://${dispatch.jobId}`;
    const purpose = req.query.trim() || "压缩前上下文衔接";
    const banks = req.banks.map((bank) => bank.id);
    const steer = `write({ path: "${agent}", content: "..." })`;
    try {
      pi.sendMessage(
        {
          customType: RECALL_HANDLE_MESSAGE_TYPE,
          attribution: "agent",
          display: true,
          content: [
            `记忆检索已在后台启动：${agent}${job}`,
            `库：${banks.join(", ")}`,
            `目的：${purpose}`,
            "可以立刻继续未被阻塞的工作；只在确实被记忆答案阻塞时调用 wait。",
            `随时用 ${steer} 追加线索或收窄范围。`,
          ].join("\n"),
          details: { ...dispatch, banks, query: purpose, anchorId: req.anchorId, steer },
        },
        { deliverAs: "nextTurn", triggerTurn: false },
      );
    } catch {
      // 回执只是提示：发送失败不能反过来打断已经启动的检索。
    }
  }

  async function request(ctx: ExtensionContext, runtime: HindsightPluginRuntime, req: RecallRequest): Promise<RecallDispatch> {
    const config = runtime.config;
    if (isRecallSubagent(ctx)) return skipped("recursion_guard", "召回子代理只做只读检索");
    if (!config.enabled || config.recallMode === "off") return skipped("recall_disabled", "配置已关闭召回");
    const main = ctx.agent.kind === "main" && ctx.agent.depth === 0 && !runtime.readOnly;
    const passive = req.trigger !== "explicit";
    if (passive && !config.passiveTriggers.includes(req.trigger as PassiveTrigger)) {
      return skipped("passive_disabled", "该会话未启用此被动触发");
    }
    const legacyChild = config.recallInSubagents && (req.trigger === "context" || req.trigger === "turn-end");
    if (passive && !main && !legacyChild) return skipped("passive_disabled", "子代理只允许显式召回");
    if (!main && ctx.agent.kind !== "sub") return skipped("identity_mismatch", "权限和宿主身份不一致");
    if (runtimeFor(ctx) !== runtime) return skipped("policy_changed", "召回策略或所属会话已改变");
    if (req.signal?.aborted === true) return skipped("aborted", "召回请求已取消");
    if (req.banks.length === 0 || req.banks.some((bank) => {
      const authorized = runtime.bank(bank.id);
      return authorized?.recall.enabled !== true || authorized.bankId !== bank.bankId;
    })) {
      return skipped("bank_disabled", "目标库不在授权的可召回范围内");
    }
    if (req.trigger === "post-compaction") {
      const sessionId = ctx.sessionManager.getSessionId();
      if (sessionId === undefined) return skipped("owner_mismatch", "无法确认所属会话");
      const key = req.anchorId ?? "compact";
      if (lastCompactKey.get(sessionId) === key) return skipped("already_requested", "该压缩边界已触发过召回");
      lastCompactKey.set(sessionId, key);
    }

    if (config.recallMode === "subagent" && main) {
      const requestId = randomUUID();
      try {
        const session = ownerSession(ctx);
        if (session === undefined) throw new DispatchFault("owner_unavailable", "找不到与调用方身份匹配的本地会话", true);
        const { agentId, jobId } = await launchRecallSubagent(pending, ctx, session, config, req, req.banks, req.signal);
        runtime.recordOperation({
          role: ctx.agent.name ?? null,
          status: "ok",
          hint: null,
          actions: ["recall", req.trigger, ...(req.anchorId === null ? [] : [req.anchorId]), `agent://${agentId}`, ...(jobId === undefined ? [] : [`proc://${jobId}`])],
        });
        const dispatch: Extract<RecallDispatch, { kind: "agent" }> = { kind: "agent", disposition: "started", requestId, agentId, ...(jobId === undefined ? {} : { jobId }) };
        if (req.trigger === "post-compaction") postHandle(ctx, dispatch, req);
        return dispatch;
      } catch (error) {
        const fault = error instanceof DispatchFault ? error : new DispatchFault("recall_error", error instanceof Error ? error.message : String(error));
        if (fault.availableFallback && config.recallFallback === "programmatic") {
          const result = await inline(ctx, runtime, req, "programmatic");
          runtime.recordOperation({ role: ctx.agent.name ?? null, status: "hint", hint: fault.code, actions: ["recall", req.trigger, fault.message] });
          return { ...result, reason: [`${fault.code}: ${fault.message}`, result.reason].filter(Boolean).join("; ") };
        }
        return { kind: "error", code: fault.code, reason: fault.message };
      }
    }

    return inline(ctx, runtime, req, !main || config.recallMode !== "judge" ? "programmatic" : "judge");
  }

  return { request, retire };
}
