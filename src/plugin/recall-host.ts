/**
 * 主动召回的原生派发面：把 omp 的 `task` 子代理当作记忆检索器。
 *
 * 这里只做三件事：把父会话的真实对话 fork 成子会话的初始记录、把检索任务写成
 * 一次性提示词、在 `before_subagent_spawn` 里把暂存文件挪到子会话产物目录并
 * 覆盖模型。没有沙箱、预算、轮询或第二套结果通道——子代理的终稿就是原生任务结果。
 */

import { randomUUID } from "node:crypto";
import { access, constants, copyFile, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { AgentTool } from "@oh-my-pi/pi-agent-core";
import { SessionManager, type ExtensionAPI, type ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { AgentRegistry } from "@oh-my-pi/pi-coding-agent/registry/agent-registry";
import { isLocalAgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session-handle";
import type { AgentSession } from "@oh-my-pi/pi-coding-agent/session/agent-session";
import { cfgTaskEnableEffort } from "@oh-my-pi/pi-coding-agent/task/settings";
import { t } from "../core/i18n.ts";
import type { BankConfig, HindsightConfig } from "../core/types.ts";
import type { RecallRequest } from "./recall-service.ts";

export class DispatchFault extends Error {
  constructor(readonly code: string, reason: string, readonly availableFallback = false) {
    super(reason);
  }
}

const RECALL_AGENT_ID = /^HindsightRecall_[a-f0-9]+(?:-\d+)?$/i;
const RUNTIME_STATE_TYPES: Record<string, true> = {
  session_init: true,
  model_change: true,
  thinking_level_change: true,
  service_tier_change: true,
};
const STAGING_ROOT = join(tmpdir(), "omp-hindsight-fork");

export const isRecallSubagent = (ctx: ExtensionContext): boolean => RECALL_AGENT_ID.test(ctx.agent.id);

/** The live local session behind this caller; ambiguous identities fail closed. */
export function ownerSession(ctx: ExtensionContext): AgentSession | undefined {
  const sm = ctx.sessionManager, file = sm.getSessionFile(), sid = sm.getSessionId();
  let exact: AgentSession | undefined, byFile: AgentSession | undefined, count = 0;
  for (const ref of AgentRegistry.global().list()) {
    const s = ref.session;
    if (!s || ref.kind !== ctx.agent.kind || ref.id !== ctx.agent.id || !isLocalAgentSession(s)) continue;
    if (s.sessionManager === sm) exact = s;
    else if (file && sid && s.sessionManager.getSessionFile() === file && s.sessionManager.getSessionId() === sid) {
      byFile = s;
      count++;
    }
  }
  return exact ?? (count === 1 ? byFile : undefined);
}

/** Whether the owner session's inner agent loop is actively streaming a turn (mid-turn compaction). */
export function isAgentLoopStreaming(session: AgentSession | undefined): boolean {
  return session?.agent?.state?.isStreaming === true;
}

/** Whether the caller session is idle (manual `/compact` or idle compaction). */
export function isSessionIdle(ctx: ExtensionContext, session: AgentSession | undefined): boolean {
  if (typeof ctx.isIdle === "function") return ctx.isIdle();
  if (session !== undefined && typeof session.isStreaming === "boolean") return !session.isStreaming;
  return !isAgentLoopStreaming(session);
}

/** Whether a launched recall job has already left the `running` state before its receipt is posted. */
export function isRecallJobSettled(session: AgentSession | undefined, jobId: string | undefined): boolean {
  if (jobId === undefined) return false;
  const job = session?.asyncJobManager?.getJob?.(jobId);
  return job !== undefined && job.status !== "running";
}

/** `memory` falls back to `smol`, then to the parent's model; an explicit selector wins. */
export function resolveRecallModel(session: AgentSession, config: HindsightConfig): string | undefined {
  const spec = config.recallModelRole.trim();
  if (spec === "inherit") return undefined;
  if (spec.includes("/")) return spec;
  if (spec === "memory") return session.settings.getModelRole("memory") ?? session.settings.getModelRole("smol") ?? undefined;
  return session.settings.getModelRole(spec) ?? undefined;
}

export interface StagedFork {
  readonly staging: string;
  readonly stagingDir: string;
  readonly artifactsDir: string;
}

interface EntryRecord {
  id?: unknown;
  type?: unknown;
  parentId?: unknown;
  firstKeptEntryId?: unknown;
}

/** Drop parent runtime state, re-parent its dependents, and bind the header to the parent cwd. */
async function finalizeStaging(file: string, cwd: string): Promise<void> {
  const records = (await readFile(file, "utf8")).split("\n").filter((line) => line.length > 0).map((line) => JSON.parse(line) as EntryRecord & Record<string, unknown>);
  const dropped = new Map<string, string | null>();
  for (const record of records) {
    if (typeof record.id !== "string" || RUNTIME_STATE_TYPES[String(record.type)] !== true) continue;
    dropped.set(record.id, typeof record.parentId === "string" ? record.parentId : null);
  }
  const surviving = (id: string | null): string | null => {
    let current = id;
    while (current !== null && dropped.has(current)) current = dropped.get(current) ?? null;
    return current;
  };
  const nextSurviving = new Map<string, string>();
  let pending: string[] = [];
  for (const record of records) {
    if (typeof record.id !== "string") continue;
    if (dropped.has(record.id)) {
      pending.push(record.id);
      continue;
    }
    for (const id of pending) nextSurviving.set(id, record.id);
    pending = [];
  }
  let headerSeen = false;
  const output: string[] = [];
  for (const record of records) {
    if (!headerSeen && record.type === "session") {
      headerSeen = true;
      output.push(JSON.stringify({ ...record, cwd }));
      continue;
    }
    if (typeof record.id !== "string") {
      output.push(JSON.stringify(record));
      continue;
    }
    if (dropped.has(record.id)) continue;
    const next: EntryRecord & Record<string, unknown> = { ...record };
    if (typeof next.parentId === "string" && dropped.has(next.parentId)) next.parentId = surviving(next.parentId);
    if (typeof next.firstKeptEntryId === "string" && dropped.has(next.firstKeptEntryId)) {
      const replacement = nextSurviving.get(next.firstKeptEntryId);
      if (replacement !== undefined) next.firstKeptEntryId = replacement;
    }
    output.push(JSON.stringify(next));
  }
  await writeFile(file, `${output.join("\n")}\n`);
}

/** Copy the parent conversation into a staging JSONL; unavailable sessions proceed un-forked. */
export async function stageConversationFork(session: AgentSession, cwd: string): Promise<StagedFork | undefined> {
  await session.sessionManager.ensureOnDisk?.();
  await session.sessionManager.flush?.();
  const parentFile = session.sessionManager.getSessionFile();
  if (!parentFile || !parentFile.endsWith(".jsonl")) return undefined;
  const stagingDir = join(STAGING_ROOT, randomUUID());
  const staging = join(stagingDir, "fork.jsonl");
  await mkdir(stagingDir, { recursive: true });
  let manager: SessionManager | undefined;
  try {
    manager = await SessionManager.forkFrom(parentFile, cwd, stagingDir, undefined, {
      copyArtifacts: false,
      suppressBreadcrumb: true,
      sessionFile: staging,
      resetInheritedCost: true,
      repairInterruptedTail: true,
    });
    manager.appendMessage({
      role: "developer",
      content: t("recall.host.fork_notice"),
      attribution: "agent",
      timestamp: Date.now(),
    });
    await manager.flush();
    await manager.close();
    manager = undefined;
    await finalizeStaging(staging, cwd);
    return { staging, stagingDir, artifactsDir: parentFile.slice(0, -".jsonl".length) };
  } catch {
    await manager?.close().catch(() => undefined);
    await rm(stagingDir, { recursive: true, force: true }).catch(() => undefined);
    return undefined;
  }
}

/** Retrieval instructions live in the task prompt itself; there is no bespoke role file. */
export function buildRecallTaskPrompt(
  req: RecallRequest,
  banks: readonly BankConfig[],
  parentAgentId: string,
  hints: readonly string[],
  forked: boolean,
): string {
  const fallback =
    req.trigger === "post-compaction"
      ? t("recall.host.fork_fallback_compaction")
      : t("recall.host.fork_fallback_default");
  const query = req.query.trim() || fallback;
  const routes = banks.flatMap((bank) => [
    t("recall.host.route_memories", { bank: bank.id }),
    t("recall.host.route_documents", { bank: bank.id }),
  ]);
  return [
    t("recall.host.role", { parentAgentId }),
    forked ? t("recall.host.forked_context") : t("recall.host.no_parent_work"),
    t("recall.host.read_only"),
    "",
    t("recall.host.task", { trigger: req.trigger, query }),
    "",
    t("recall.host.authorized_banks"),
    ...banks.map((bank) =>
      bank.description === null
        ? t("recall.host.bank_item", { id: bank.id })
        : t("recall.host.bank_item_described", { id: bank.id, description: bank.description }),
    ),
    "",
    t("recall.host.browse"),
    ...routes,
    ...(hints.length === 0 ? [] : ["", t("recall.host.hints"), ...hints.map((hint) => t("recall.host.hint_item", { hint }))]),
    "",
    t("recall.host.steer", { parentAgentId }),
    t("recall.host.final_report"),
  ].join("\n");
}

export interface PendingRecall {
  readonly name: string;
  readonly staging?: string;
  readonly stagingDir?: string;
  readonly artifactsDir?: string;
  readonly model?: string;
}

async function moveFile(from: string, to: string): Promise<void> {
  try {
    await rename(from, to);
  } catch (error) {
    if (!(error instanceof Error && "code" in error && (error as NodeJS.ErrnoException).code === "EXDEV")) throw error;
    await copyFile(from, to, constants.COPYFILE_EXCL);
    await rm(from, { force: true });
  }
}

/** One hook pair per registration: stage the fork for its spawn, clean temp dirs on shutdown. */
export function installForkHooks(pi: ExtensionAPI): Map<string, PendingRecall> {
  const pending = new Map<string, PendingRecall>();
  pi.on("before_subagent_spawn", async (event) => {
    let callId: string | undefined;
    let entry: PendingRecall | undefined;
    for (const [id, candidate] of pending) {
      const spawnKey = event.spawnKey;
      const suffix = spawnKey?.startsWith(`${candidate.name}-`) === true ? spawnKey.slice(candidate.name.length + 1) : undefined;
      const matched = event.parentToolCallId === id || spawnKey === candidate.name || (suffix !== undefined && /^\d+$/.test(suffix));
      if (matched) {
        callId = id;
        entry = candidate;
        break;
      }
    }
    if (entry === undefined || callId === undefined) return;
    pending.delete(callId);
    if (entry.staging !== undefined && entry.artifactsDir !== undefined) {
      const target = join(entry.artifactsDir, `${event.spawnKey ?? entry.name}.jsonl`);
      try {
        const occupied = await access(target).then(() => true, () => false);
        if (!occupied) {
          await mkdir(entry.artifactsDir, { recursive: true });
          await moveFile(entry.staging, target);
        }
      } catch (error) {
        pi.logger.warn("hindsight.recall.stage_move_failed", { error: error instanceof Error ? error.message : String(error) });
      } finally {
        if (entry.stagingDir !== undefined) await rm(entry.stagingDir, { recursive: true, force: true }).catch(() => undefined);
      }
    }
    return entry.model === undefined ? undefined : { model: entry.model };
  });
  pi.on("session_shutdown", async () => {
    for (const entry of pending.values()) {
      if (entry.stagingDir !== undefined) await rm(entry.stagingDir, { recursive: true, force: true }).catch(() => undefined);
    }
    pending.clear();
  });
  return pending;
}

/** Launch the retrieval subagent through the built-in `task` tool and return its live handles. */
export async function launchRecallSubagent(
  pendingMap: Map<string, PendingRecall>,
  ctx: ExtensionContext,
  session: AgentSession,
  config: HindsightConfig,
  req: RecallRequest,
  banks: readonly BankConfig[],
  signal: AbortSignal | undefined,
): Promise<{ agentId: string; jobId?: string }> {
  if (session.asyncJobManager === undefined) {
    throw new DispatchFault("job_manager_unavailable", t("recall.host.fault.job_manager_unavailable"), true);
  }
  if (session.getPlanModeState()?.enabled === true) {
    throw new DispatchFault("plan_mode", t("recall.host.fault.plan_mode"), true);
  }
  const taskTool: AgentTool | undefined = session.getToolForEvalBridge("task") ?? session.getToolByName("task");
  if (taskTool === undefined) {
    throw new DispatchFault("native_task_unavailable", t("recall.host.fault.native_task_unavailable"), true);
  }

  const callId = `hindsight-recall-${randomUUID()}`;
  const name = `HindsightRecall_${randomUUID().replaceAll("-", "").slice(0, 12)}`;
  const model = resolveRecallModel(session, config);
  // The host must expose per-task effort before a spawn may carry one (task.enableEffort).
  const effort = config.recallEffort !== undefined && cfgTaskEnableEffort.get(session.settings)
    ? { effort: config.recallEffort }
    : {};
  const forked = await stageConversationFork(session, ctx.cwd);
  pendingMap.set(callId, {
    name,
    ...(forked === undefined ? {} : { staging: forked.staging, stagingDir: forked.stagingDir, artifactsDir: forked.artifactsDir }),
    ...(model === undefined ? {} : { model }),
  });

  try {
    const result = await taskTool.execute(
      callId,
      {
        name,
        agent: "task",
        task: buildRecallTaskPrompt(req, banks, ctx.agent.id, config.recallSearchHints, forked !== undefined),
        solutionSpace: t("recall.host.solution_space"),
        isolated: false,
        ...effort,
      },
      signal,
      undefined,
    );
    const details = result.details as { progress?: readonly { id?: unknown }[]; async?: { type?: unknown; jobId?: unknown } } | undefined;
    const agentId = details?.progress?.[0]?.id;
    if (result.isError === true || typeof agentId !== "string" || agentId.length === 0) {
      const text = result.content.map((part: { readonly type: string; readonly text?: string }) => (part.type === "text" ? part.text ?? "" : "")).join(" ").trim();
      throw new DispatchFault("native_dispatch_uncertain", text || t("recall.host.fault.dispatch_uncertain"));
    }
    const jobId = details?.async?.type === "task" && typeof details.async.jobId === "string" && details.async.jobId.length > 0
      ? details.async.jobId
      : undefined;
    return { agentId, ...(jobId === undefined ? {} : { jobId }) };
  } catch (error) {
    pendingMap.delete(callId);
    if (forked !== undefined) await rm(forked.stagingDir, { recursive: true, force: true }).catch(() => undefined);
    throw error instanceof DispatchFault ? error : new DispatchFault("native_dispatch_uncertain", error instanceof Error ? error.message : String(error));
  }
}
