/**
 * 召回协调：判一次该不该召回、走原生任务还是内联引擎，然后把派发结果原样交回。
 * 没有准入队列、并发槽位、冷却或重投；子代理的终稿由宿主原生任务结果送达。
 */

import { randomUUID } from "node:crypto";
import type { CustomMessagePayload, ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import type { PassiveTrigger } from "../../ssot/spec.ts";
import { t, withLocale } from "../core/i18n.ts";
import type { BankConfig } from "../core/types.ts";
import {
  DispatchFault,
  installForkHooks,
  isAgentLoopStreaming,
  isRecallJobSettled,
  isRecallSubagent,
  isSessionIdle,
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

interface PendingCompactionHandle {
  readonly runtime: HindsightPluginRuntime;
  readonly dispatch: Extract<RecallDispatch, { kind: "agent" }>;
  readonly req: RecallRequest;
}

export function createRecallService(pi: ExtensionAPI, inline: InlineRecallFn): RecallService {
  const pending = installForkHooks(pi);
  /** sessionId → 已触发过的压缩边界：同一压缩最多召回一次。 */
  const lastCompactKey = new Map<string, string>();
  /** sessionId → 在 `session_before_compact` 派发、待 `session_compact` 落盘后投递的句柄回执。 */
  const pendingHandles = new Map<string, PendingCompactionHandle>();
  const retire = (sessionId: string) => {
    const normalized = sessionId.replace(/^session:/, "");
    lastCompactKey.delete(sessionId);
    lastCompactKey.delete(normalized);
    pendingHandles.delete(sessionId);
    pendingHandles.delete(normalized);
  };
  const retireCaller = (_event: unknown, ctx: ExtensionContext) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (sessionId !== undefined) retire(sessionId);
  };
  pi.on("session_shutdown", retireCaller);
  pi.on("session_clear", retireCaller);
  pi.on("session_switch", retireCaller);

  // 回执卡必须在 `session_compact` 之后投递：压缩前发在空闲压缩时会落在旧上下文一侧，
  // 且在流式压缩时用 `deliverAs: "nextTurn"` 会滞留到下一次用户 prompt 才冲出。
  pi.on("session_compact", (_event, ctx) => {
    const sessionId = ctx.sessionManager.getSessionId();
    if (sessionId === undefined) return;
    const staged = pendingHandles.get(sessionId);
    if (staged === undefined) return;
    pendingHandles.delete(sessionId);
    if (runtimeFor(ctx) !== staged.runtime) return;
    const session = ownerSession(ctx);
    if (isRecallJobSettled(session, staged.dispatch.jobId)) return;
    withLocale(staged.runtime.locale, () => postHandle(ctx, session, staged.dispatch, staged.req));
  });

  function postHandle(
    ctx: ExtensionContext,
    session: AgentSession | undefined,
    dispatch: Extract<RecallDispatch, { kind: "agent" }>,
    req: RecallRequest,
  ) {
    const agent = `agent://${dispatch.agentId}`;
    const job = dispatch.jobId === undefined ? "" : t("recall.service.handle_job", { jobId: dispatch.jobId });
    const purpose = req.query.trim() || t("recall.service.purpose_compaction");
    const banks = req.banks.map((bank) => bank.id);
    const steer = `write({ path: "${agent}", content: "..." })`;
    const payload = {
      customType: RECALL_HANDLE_MESSAGE_TYPE,
      attribution: "agent" as const,
      display: true,
      content: [
        t("recall.service.handle_started", { agent, job }),
        t("recall.service.handle_banks", { banks: banks.join(", ") }),
        t("recall.service.handle_purpose", { purpose }),
        t("recall.service.handle_continue"),
        t("recall.service.handle_steer", { steer }),
      ].join("\n"),
      details: { ...dispatch, banks, query: purpose, anchorId: req.anchorId, steer },
    };
    try {
      if (isSessionIdle(ctx, session)) {
        // 空闲压缩：默认投递立即落盘并渲染在压缩条目之后，且不触发新回合。
        pi.sendMessage(payload, { triggerTurn: false });
      } else if (isAgentLoopStreaming(session)) {
        // Mid-turn 压缩：当前 agent loop 仍在跑，用 aside 在紧接的下一步边界注入，可即时 steer。
        pi.sendMessage(payload, { deliverAs: "aside" });
      } else {
        // Post-turn / pre-prompt 收尾中：避免 nextTurn 滞留到下轮新消息，也避免 aside 额外唤醒一轮模型。
        pi.sendMessage({ ...payload, excludeFromContext: true }, { triggerTurn: false });
      }
    } catch {
      // 回执只是提示：发送失败不能反过来打断已经启动的检索。
    }
  }

  async function request(ctx: ExtensionContext, runtime: HindsightPluginRuntime, req: RecallRequest): Promise<RecallDispatch> {
    // 回执、跳过原因都在后台异步上下文里生成：显式带上会话语言，别依赖调用方是否已包好。
    return withLocale(runtime.locale, async (): Promise<RecallDispatch> => {
      const config = runtime.config;
      if (isRecallSubagent(ctx)) return skipped("recursion_guard", t("recall.service.skip.recursion_guard"));
      if (!config.enabled || config.recallMode === "off") return skipped("recall_disabled", t("recall.service.skip.recall_disabled"));
      const main = ctx.agent.kind === "main" && ctx.agent.depth === 0 && !runtime.readOnly;
      const passive = req.trigger !== "explicit";
      if (passive && !config.passiveTriggers.includes(req.trigger as PassiveTrigger)) {
        return skipped("passive_disabled", t("recall.service.skip.passive_trigger"));
      }
      const legacyChild = config.recallInSubagents && (req.trigger === "context" || req.trigger === "turn-end");
      if (passive && !main && !legacyChild) return skipped("passive_disabled", t("recall.service.skip.subagent_explicit"));
      if (!main && ctx.agent.kind !== "sub") return skipped("identity_mismatch", t("recall.service.skip.identity"));
      if (runtimeFor(ctx) !== runtime) return skipped("policy_changed", t("recall.service.skip.policy_changed"));
      if (req.signal?.aborted === true) return skipped("aborted", t("recall.service.skip.aborted"));
      if (req.banks.length === 0 || req.banks.some((bank) => {
        const authorized = runtime.bank(bank.id);
        return authorized?.recall.enabled !== true || authorized.bankId !== bank.bankId;
      })) {
        return skipped("bank_disabled", t("recall.service.skip.bank_disabled"));
      }
      if (req.trigger === "post-compaction") {
        const sessionId = ctx.sessionManager.getSessionId();
        if (sessionId === undefined) return skipped("owner_mismatch", t("recall.service.skip.owner_unknown"));
        const key = req.anchorId ?? "compact";
        if (lastCompactKey.get(sessionId) === key) return skipped("already_requested", t("recall.service.skip.already_requested"));
        lastCompactKey.set(sessionId, key);
      }

      if (config.recallMode === "subagent" && main) {
        const requestId = randomUUID();
        try {
          const session = ownerSession(ctx);
          if (session === undefined) {
            throw new DispatchFault("owner_unavailable", t("recall.host.fault.owner_unavailable"), true);
          }
          const { agentId, jobId } = await launchRecallSubagent(pending, ctx, session, config, req, req.banks, req.signal);
          runtime.recordOperation({
            role: ctx.agent.name ?? null,
            status: "ok",
            hint: null,
            actions: ["recall", req.trigger, ...(req.anchorId === null ? [] : [req.anchorId]), `agent://${agentId}`, ...(jobId === undefined ? [] : [`proc://${jobId}`])],
          });
          const dispatch: Extract<RecallDispatch, { kind: "agent" }> = { kind: "agent", disposition: "started", requestId, agentId, ...(jobId === undefined ? {} : { jobId }) };
          if (req.trigger === "post-compaction") {
            const sessionId = ctx.sessionManager.getSessionId();
            if (sessionId !== undefined) pendingHandles.set(sessionId, { runtime, dispatch, req });
          }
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
    });
  }

  return { request, retire };
}
