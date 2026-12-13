/**
 * 提示词资源包（Prompt Pack）：把 judge 判据、解构器系统提示、召回重排指令与工具文案
 * 收成一份按目录分层的资源。
 *
 * 分层顺序：内置 → 全局 `~/.omp/agent/hindsight-prompts/` → 项目 `<cwd>/.omp/prompts/hindsight/`
 * → 配置项 `promptPack`。每份文件独立覆盖，没覆盖的项回退上一层。
 *
 * judge 判据与工具文案是两条独立的加载路径：注册工具只需要 guidance，默认 direct 路径
 * 不解析、不校验 judge Markdown。judge 按题惰性读取——取某一题的副本时才读盘，完整性
 * 检查发生在那一刻（以及 `judgePackProblems` 的显式校验里），所以 legacy 通道没被选中
 * 时，`packs/*\/judge/*.md` 一个字节都不会被读。
 */

import { readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { JUDGE_QUESTIONS, type JudgeQuestionId } from "../../ssot/spec.ts";
import { t } from "./i18n.ts";

export interface JudgePrompt {
  readonly instructions: string;
  readonly criteria: Readonly<Record<string, string>>;
}

export interface PromptPack {
  /** 按题惰性读取：访问某一题才读该题的 Markdown 并校验完整性。 */
  readonly judge: Readonly<Record<JudgeQuestionId, JudgePrompt>>;
  readonly decomposer: { readonly system: string };
  readonly recall: { readonly rerankInstructions: string };
  readonly guidance: { readonly toolDescription: string; readonly retainNudgeText: string };
}

export interface LoadPromptPackOptions {
  /** 项目根：项目层覆盖固定读 `<cwd>/.omp/prompts/hindsight/`。 */
  readonly cwd: string;
  /** 配置项 `promptPack`：包名或本地相对/绝对路径；空值与 `default` 表示只用内置包。 */
  readonly promptPack?: string | null;
  /** 全局覆盖根；默认 `~/.omp/agent/hindsight-prompts`，测试可注入临时目录。 */
  readonly globalDir?: string;
}

const BUILTIN_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "packs", "default");

/** 全局覆盖根：与配置文件的全局层同在 `.omp/agent` 下。 */
export function defaultPromptGlobalDir(): string {
  return join(homedir(), ".omp", "agent", "hindsight-prompts");
}

// ─────────────────────────────────────────────────────────────
// Markdown 解析
//   `# Instructions` / `## Instructions` 下是题面；`# Criteria` / `## Criteria` 下
//   每个 `## option` 或 `### option` 是一份判据。其余行原样归入当前块。
// ─────────────────────────────────────────────────────────────

export interface JudgeFileCopy {
  readonly instructions: string | null;
  readonly criteria: Readonly<Record<string, string>>;
}

const INSTRUCTIONS_HEADING = /^#{1,2}\s+Instructions\s*$/;
const CRITERIA_HEADING = /^#{1,2}\s+Criteria\s*$/;
const OPTION_HEADING = /^#{1,3}\s+(.+?)\s*$/;

export function parseJudgeFile(text: string): JudgeFileCopy {
  const criteria: Record<string, string> = {};
  let instructions: string | null = null;
  let section: "none" | "instructions" | "criteria" = "none";
  let option: string | null = null;
  let body: string[] = [];

  const flush = (): void => {
    const content = body.join("\n").trim();
    body = [];
    if (content.length === 0) return;
    if (section === "instructions") {
      instructions = instructions === null ? content : `${instructions}\n\n${content}`;
      return;
    }
    if (section === "criteria" && option !== null) criteria[option] = content;
  };

  for (const line of text.split(/\r?\n/)) {
    if (INSTRUCTIONS_HEADING.test(line)) {
      flush();
      section = "instructions";
      option = null;
      continue;
    }
    if (CRITERIA_HEADING.test(line)) {
      flush();
      section = "criteria";
      option = null;
      continue;
    }
    const heading = section === "criteria" ? OPTION_HEADING.exec(line) : null;
    if (heading !== null) {
      flush();
      option = heading[1]!.trim();
      continue;
    }
    if (section !== "none") body.push(line);
  }
  flush();

  return { instructions, criteria };
}

// ─────────────────────────────────────────────────────────────
// 读写与合并
// ─────────────────────────────────────────────────────────────

function readText(path: string): string | null {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return null;
  }
}

/** 单文件文本项：整份文件就是内容，去掉首尾空白；空文件视为没有覆盖。 */
function readBlock(dir: string, relative: string): string | null {
  const text = readText(join(dir, relative));
  if (text === null) return null;
  const trimmed = text.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function readJudge(dir: string, questionId: JudgeQuestionId): JudgeFileCopy | null {
  const text = readText(join(dir, "judge", `${questionId}.md`));
  return text === null ? null : parseJudgeFile(text);
}

/** 低优先级目录在前：后面的层逐项覆盖题面与判据，未覆盖的项沿用下层。 */
function loadJudgeQuestion(dirs: readonly string[], questionId: JudgeQuestionId): JudgePrompt {
  const spec = JUDGE_QUESTIONS.find((candidate) => candidate.id === questionId);
  let instructions: string | null = null;
  const criteria: Record<string, string> = {};

  for (const dir of dirs) {
    const copy = readJudge(dir, questionId);
    if (copy === null) continue;
    if (copy.instructions !== null) instructions = copy.instructions;
    Object.assign(criteria, copy.criteria);
  }

  if (instructions === null) {
    throw new Error(t("pack.missing_instructions", { question: questionId }));
  }
  if (spec !== undefined && Array.isArray(spec.optionsFrom)) {
    const missing = spec.optionsFrom.filter((option) => criteria[option] === undefined);
    if (missing.length > 0) {
      throw new Error(
        t("pack.missing_criteria", { question: questionId, options: missing.join(", ") }),
      );
    }
  }
  return { instructions, criteria };
}

/**
 * 惰性 judge 视图：每道题一个 getter，第一次访问才读盘并校验。属性保持可枚举，
 * `Object.entries` / `toEqual` 仍能像普通对象一样工作。
 */
function lazyJudge(
  load: (questionId: JudgeQuestionId) => JudgePrompt,
): Readonly<Record<JudgeQuestionId, JudgePrompt>> {
  const cache = new Map<JudgeQuestionId, JudgePrompt>();
  const target: Record<string, JudgePrompt> = {};
  for (const spec of JUDGE_QUESTIONS) {
    const questionId = spec.id as JudgeQuestionId;
    Object.defineProperty(target, questionId, {
      enumerable: true,
      configurable: false,
      get: () => {
        const cached = cache.get(questionId);
        if (cached !== undefined) return cached;
        const copy = load(questionId);
        cache.set(questionId, copy);
        return copy;
      },
    });
  }
  return target as Readonly<Record<JudgeQuestionId, JudgePrompt>>;
}

/** 单文件文本项的逐层覆盖；内置层缺失就是资源包缺陷，直接抛。 */
function layeredBlock(dirs: readonly string[], relative: string): string {
  let value: string | null = null;
  for (const dir of dirs) value = readBlock(dir, relative) ?? value;
  if (value === null) throw new Error(t("pack.missing_builtin_file", { file: relative }));
  return value;
}

function loadPack(dirs: readonly string[]): PromptPack {
  return {
    judge: lazyJudge((questionId) => loadJudgeQuestion(dirs, questionId)),
    decomposer: { system: layeredBlock(dirs, "decomposer/system.md") },
    recall: { rerankInstructions: layeredBlock(dirs, "recall/rerank.md") },
    guidance: {
      toolDescription: layeredBlock(dirs, "guidance/tool_description.md"),
      retainNudgeText: layeredBlock(dirs, "guidance/retain_nudge.md"),
    },
  };
}

// ─────────────────────────────────────────────────────────────
// 内置包
// ─────────────────────────────────────────────────────────────

let builtin: PromptPack | undefined;

/**
 * 同步提供内置包：工具注册与运行时默认值在模块加载期就要能取到。
 * guidance/decomposer/recall 立即读取；judge 每题惰性读取，不碰 `packs/default/judge/**`。
 */
export function getBuiltinPromptPack(): PromptPack {
  builtin ??= loadPack([BUILTIN_DIR]);
  return builtin;
}

// ─────────────────────────────────────────────────────────────
// 完整性校验（legacy 通道与资源包测试用）
// ─────────────────────────────────────────────────────────────

/**
 * 逐题检查 judge Markdown：题面存在，SSOT 登记的静态选项都有判据。
 * 返回人类可读的问题列表；空数组表示完整。只有这里与真正取题时才会读 judge 文件。
 */
export function judgePackProblems(pack: PromptPack): readonly string[] {
  const problems: string[] = [];
  for (const spec of JUDGE_QUESTIONS) {
    const questionId = spec.id as JudgeQuestionId;
    let copy: JudgePrompt;
    try {
      copy = pack.judge[questionId];
    } catch (error) {
      problems.push(error instanceof Error ? error.message : String(error));
      continue;
    }
    if (copy.instructions.trim().length === 0) {
      problems.push(t("pack.judge_missing_instructions", { question: questionId }));
      continue;
    }
    if (!Array.isArray(spec.optionsFrom)) continue;
    for (const option of spec.optionsFrom) {
      if ((copy.criteria[option] ?? "").trim().length === 0) {
        problems.push(t("pack.judge_missing_criteria", { question: questionId, option }));
      }
    }
  }
  return problems;
}

// ─────────────────────────────────────────────────────────────
// 分层加载
// ─────────────────────────────────────────────────────────────

/** 配置值是路径就按路径解析（`~` 展开、相对路径按 cwd），是名字就到全局覆盖根下找同名目录。 */
function explicitPackDir(value: string | null | undefined, cwd: string, globalDir: string): string | null {
  const trimmed = value?.trim() ?? "";
  if (trimmed.length === 0 || trimmed === "default") return null;
  if (trimmed === "~") return homedir();
  if (trimmed.startsWith("~/")) return join(homedir(), trimmed.slice(2));
  if (isAbsolute(trimmed) || trimmed.startsWith(".") || trimmed.includes("/") || trimmed.includes("\\")) {
    return resolve(cwd, trimmed);
  }
  return join(globalDir, trimmed);
}

const cache = new Map<string, PromptPack>();

/**
 * 解析当前生效的提示词包。同一份配置只读一次盘：包内容在进程内缓存，改包后重启
 * 会话进程才生效，与 omp 对扩展代码的加载粒度一致。
 *
 * 每次注册/会话各自给出自己的 cwd 与显式包，缓存键完整覆盖这三层根目录，
 * 因此不同会话不会读到彼此的覆盖。
 */
export function loadPromptPack(options: LoadPromptPackOptions): PromptPack {
  const globalDir = options.globalDir ?? defaultPromptGlobalDir();
  const explicit = explicitPackDir(options.promptPack, options.cwd, globalDir);
  const key = `${options.cwd}\u0000${globalDir}\u0000${explicit ?? ""}`;
  const cached = cache.get(key);
  if (cached !== undefined) return cached;

  const dirs = [BUILTIN_DIR, globalDir, join(options.cwd, ".omp", "prompts", "hindsight")];
  if (explicit !== null) dirs.push(explicit);
  const pack = loadPack(dirs);
  cache.set(key, pack);
  return pack;
}
