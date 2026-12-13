/**
 * legacy 通道的宿主绑定：omp 的 System One judge（`resolveJudge({purpose:"hindsight"})`）
 * 与解构模型 `decomposerRole`（`completeSimple`）。
 *
 * 这个模块是默认路径之外的隔离层：`plugin/tool.ts` 只在计划真被判定为 `legacy`
 * （`routingMode:"judge"`，或 `hybrid` 下落到旧分类器）时才动态 import 它。显式动作、
 * `direct` 自然语言与召回委派都不会装载本模块，因此默认配置下 judge 和解构模型既不
 * 解析也不加载，judge Markdown 也不会被读取。
 *
 * 宿主能力不可用时返回结构化提示，而不是把异常抛回工具调用。
 */

import type { ExtensionAPI, ExtensionContext } from "@oh-my-pi/pi-coding-agent";
import { roleCandidatePool } from "@oh-my-pi/pi-coding-agent/config/model-roles";
import { resolveRoleChain } from "@oh-my-pi/pi-coding-agent/config/model-resolver";
import { Settings } from "@oh-my-pi/pi-coding-agent/config/settings";
import { journalJudgmentUsage, resolveJudge, type ChainJudge } from "@oh-my-pi/pi-coding-agent/judgment";
import { completeSimple, type JudgmentState, type Questions } from "@oh-my-pi/pi-ai";
import type { DecomposedStep, DecomposerPort } from "../core/decomposer.ts";
import { hintFor } from "../core/direct.ts";
import { isRecord } from "../core/guards.ts";
import { t } from "../core/i18n.ts";
import type { JudgeAnswer, JudgePort } from "../core/judge.ts";
import { matchPath } from "../core/paths.ts";
import { judgePackProblems, type PromptPack } from "../core/prompt-pack.ts";
import type { HeuristicHint, HindsightConfig } from "../core/types.ts";

/** 判定端口只需要这四样宿主事实；收窄之后，工具调用之外的装配也能接同一个端口。 */
export type JudgeHost = Pick<ExtensionContext, "cwd" | "modelRegistry" | "model" | "sessionManager">;

export interface LegacyPortsOptions {
  readonly pi: Pick<ExtensionAPI, "logger">;
  readonly ctx: JudgeHost;
  readonly config: HindsightConfig;
  readonly pack: PromptPack;
}

/** 装载结果：ready 才能执行 legacy 计划；unavailable 带一条可照抄的修复提示。 */
export type LegacyPorts =
  | { readonly status: "ready"; readonly judge: JudgePort; readonly decompose: DecomposerPort }
  | { readonly status: "unavailable"; readonly hint: HeuristicHint };

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function unavailable(reason: string, suggestedAction: string): LegacyPorts {
  return { status: "unavailable", hint: hintFor("unresolved_intent", reason, suggestedAction) };
}

async function resolveLegacyJudge(ctx: JudgeHost): Promise<ChainJudge> {
  const settings = (await Settings.current) ?? (await Settings.loadReadOnly({ cwd: ctx.cwd }));
  return resolveJudge({
    settings,
    registry: ctx.modelRegistry,
    sessionModel: ctx.model,
    sessionId: ctx.sessionManager.getSessionId(),
    purpose: "hindsight",
    onUsage: journalJudgmentUsage(ctx.sessionManager),
  });
}

/** core 的题目形状与 omp 的 `ChoiceQuestion` 同形；只留 choice/confidence/probabilities。 */
function portFrom(judge: ChainJudge): JudgePort {
  return async (state, questions) => {
    const result = await judge.judge({
      state: state as JudgmentState,
      questions: questions as unknown as Questions,
    });
    const answers: Record<string, JudgeAnswer> = {};
    for (const [id, answer] of Object.entries(result.answers)) {
      if (answer.type !== "choice") continue;
      answers[id] = { choice: answer.choice, confidence: answer.confidence, probabilities: answer.probabilities };
    }
    const missing = Object.keys(questions).filter((id) => answers[id] === undefined);
    if (missing.length > 0) throw new Error(t("legacy.judge_no_answer", { ids: missing.join(", ") }));
    return answers;
  };
}

/**
 * 真正执行一次 legacy 计划前的装载：先校验提示词包，再解析 judge。
 * 任何失败都收敛成一条提示，绝不把异常抛给工具调用方。
 */
export async function loadLegacyPorts(options: LegacyPortsOptions): Promise<LegacyPorts> {
  let problems: readonly string[];
  try {
    problems = judgePackProblems(options.pack);
  } catch (error) {
    return unavailable(
      t("legacy.pack_unreadable", { error: messageOf(error) }),
      t("legacy.use_action"),
    );
  }
  if (problems.length > 0) {
    const shown = problems.slice(0, 3).join(t("legacy.issue_separator"));
    return unavailable(
      t("legacy.pack_incomplete", {
        issues: shown,
        more: problems.length > 3 ? t("legacy.pack_more", { count: problems.length }) : "",
      }),
      t("legacy.pack_fix"),
    );
  }

  let judge: ChainJudge;
  try {
    judge = await resolveLegacyJudge(options.ctx);
  } catch (error) {
    return unavailable(
      t("legacy.unavailable", { error: messageOf(error) }),
      t("legacy.unavailable_fix"),
    );
  }

  return {
    status: "ready",
    judge: portFrom(judge),
    decompose: createLegacyDecomposerPort(options.pi, options.ctx, options.config, options.pack),
  };
}

// ─────────────────────────────────────────────────────────────
// 判定端口：每次调用时解析（旧适配层接口，Wave 3 生命周期仍可能引用）
// ─────────────────────────────────────────────────────────────

export function createLegacyJudgePort(ctx: JudgeHost): JudgePort {
  return async (state, questions) => portFrom(await resolveLegacyJudge(ctx))(state, questions);
}

// ─────────────────────────────────────────────────────────────
// 解构端口：decomposerRole
// ─────────────────────────────────────────────────────────────

export function createLegacyDecomposerPort(
  pi: Pick<ExtensionAPI, "logger">,
  ctx: JudgeHost,
  config: HindsightConfig,
  pack: PromptPack,
): DecomposerPort {
  return async (intent) => {
    try {
      const settings = (await Settings.current) ?? (await Settings.loadReadOnly({ cwd: ctx.cwd }));
      const role = config.decomposerRole;
      const model = resolveRoleChain(role, settings, roleCandidatePool(role, settings, ctx.modelRegistry))[0]?.model;
      if (model === undefined) throw new Error(t("legacy.model_role_missing", { role }));
      const sessionId = ctx.sessionManager.getSessionId();
      const response = await completeSimple(
        model,
        {
          systemPrompt: [pack.decomposer.system],
          messages: [{ role: "user", content: [{ type: "text", text: intent }], timestamp: Date.now() }],
        },
        {
          apiKey: ctx.modelRegistry.resolver(model, sessionId),
          sessionId,
          maxTokens: 3000,
          // 解构是机械切分：开思考会让思考预算吃掉整段输出（stopReason=length），
          // 结果只剩空数组，等于每次都走本地切分。但 `magpie/group/*` 这类路由模型
          // 仍会思考约 1200 token，所以预算按实测留到 3000。
          disableReasoning: true,
          signal: config.timeoutMs > 0 ? AbortSignal.timeout(config.timeoutMs) : undefined,
        },
      );
      if (response.stopReason === "error" || response.stopReason === "length") {
        throw new Error(
          t("legacy.decompose_incomplete", {
            stopReason: response.stopReason,
            detail:
              response.errorMessage === undefined || response.errorMessage.length === 0
                ? ""
                : t("legacy.error_detail", { message: response.errorMessage }),
          }),
        );
      }
      const text = response.content
        .filter((block) => block.type === "text")
        .map((block) => block.text)
        .join("\n");
      const bankIds = new Set(config.banks.map((bank) => bank.id));
      return parseSteps(text).map((step) => {
        if (step.target === null || bankIds.has(step.target) || matchPath(step.target) !== null) return step;
        // 模型会编出既不是 bank 短名、也不是已登记路径的 target；留着它只会把选库带进歧义。
        pi.logger.warn("hindsight.decompose.target_dropped", { target: step.target });
        return { ...step, target: null };
      });
    } catch (error) {
      // 解构失败回退单步：core 收到空数组就本地切分，用户的原文不会丢。
      pi.logger.warn("hindsight.decompose.failed", { error: messageOf(error) });
      return [];
    }
  };
}

function parseSteps(text: string): DecomposedStep[] {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(text);
  const body = (fenced?.[1] ?? text).trim();
  const start = body.indexOf("{");
  const end = body.lastIndexOf("}");
  if (start < 0 || end <= start) return [];

  let parsed: unknown;
  try {
    parsed = JSON.parse(body.slice(start, end + 1));
  } catch {
    return [];
  }
  const raw = isRecord(parsed) && Array.isArray(parsed.steps) ? parsed.steps : Array.isArray(parsed) ? parsed : [];
  const steps: DecomposedStep[] = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const command = typeof entry.command === "string" ? entry.command.trim() : "";
    if (command.length === 0) continue;
    steps.push({
      command,
      payload: optionalText(entry.payload),
      file: optionalText(entry.file),
      target: optionalText(entry.target),
    });
  }
  return steps;
}

function optionalText(value: unknown): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}
