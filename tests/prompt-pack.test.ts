/**
 * 提示词资源包：内置包完整性、judge 惰性读取、项目层单文件覆盖、显式包优先级与 Markdown 解析。
 *
 * 这里只碰本地文件，不发网络请求，也不调用任何模型。
 */

import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { JUDGE_QUESTIONS, type JudgeQuestionId } from "../ssot/spec.ts";
import {
  getBuiltinPromptPack,
  judgePackProblems,
  loadPromptPack,
  parseJudgeFile,
  type JudgePrompt,
  type PromptPack,
} from "../src/core/prompt-pack.ts";

let tempDir: string;

beforeEach(async () => {
  tempDir = await mkdtemp(join(tmpdir(), "hs-prompt-pack-"));
});

afterEach(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

async function writeProjectFile(relative: string, content: string): Promise<string> {
  const path = join(tempDir, ".omp", "prompts", "hindsight", relative);
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, content, "utf8");
  return path;
}

function copyOf(pack: PromptPack, questionId: JudgeQuestionId): JudgePrompt {
  return pack.judge[questionId];
}

describe("内置提示词包", () => {
  test("覆盖 SSOT 登记的全部题目与静态选项", () => {
    const pack = getBuiltinPromptPack();
    expect(judgePackProblems(pack)).toEqual([]);
    for (const question of JUDGE_QUESTIONS) {
      const copy = copyOf(pack, question.id as JudgeQuestionId);
      expect(copy.instructions.length).toBeGreaterThan(0);
      if (!Array.isArray(question.optionsFrom)) continue;
      for (const option of question.optionsFrom) {
        expect(copy.criteria[option]?.length ?? 0).toBeGreaterThan(0);
      }
    }
  });

  test("guidance 与解构器提示在默认路径可用，judge 判据不参与工具文案", () => {
    const pack = getBuiltinPromptPack();
    expect(pack.guidance.toolDescription).toContain("hindsight://");
    expect(pack.guidance.retainNudgeText.length).toBeGreaterThan(0);
    expect(pack.decomposer.system.length).toBeGreaterThan(0);
    expect(pack.recall.rerankInstructions.length).toBeGreaterThan(0);
  });
});

describe("judge 判据惰性读取", () => {
  test("装载提示词包时不读 judge 文件；真正取题时才读当前磁盘内容", async () => {
    const override = await writeProjectFile(
      "judge/action_family.md",
      "# Instructions\n加载时就该看到的题面。\n",
    );
    const pack = loadPromptPack({ cwd: tempDir, globalDir: join(tempDir, "global-missing") });

    // 装载之后删掉覆盖文件：若装载时已读盘，这里仍会看到覆盖文案。
    await unlink(override);
    const copy = copyOf(pack, "action_family");
    expect(copy.instructions).toBe(getBuiltinPromptPack().judge.action_family.instructions);
  });

  test("逐题校验只在显式调用时发生，且能指出缺判据的题", () => {
    const builtin = getBuiltinPromptPack();
    const brokenJudge = {
      ...builtin.judge,
      action_family: { instructions: "题面", criteria: {} },
    } as unknown as Readonly<Record<JudgeQuestionId, JudgePrompt>>;
    const problems = judgePackProblems({ ...builtin, judge: brokenJudge });
    expect(problems.some((problem) => problem.includes("action_family") && problem.includes("criteria"))).toBe(true);
  });
});

describe("分层覆盖", () => {
  test("项目层只放一个题面文件时，其余题目与未改判据回退内置包", async () => {
    await writeProjectFile(
      "judge/action_family.md",
      "# Instructions\n改写后的族系题面。\n\n# Criteria\n\n## memory_query\n改写后的检索判据。\n",
    );
    const builtin = getBuiltinPromptPack();
    const pack = loadPromptPack({ cwd: tempDir, globalDir: join(tempDir, "global-missing") });

    expect(copyOf(pack, "action_family").instructions).toBe("改写后的族系题面。");
    expect(copyOf(pack, "action_family").criteria.memory_query).toBe("改写后的检索判据。");
    expect(copyOf(pack, "action_family").criteria.memory_retain).toBe(
      copyOf(builtin, "action_family").criteria.memory_retain,
    );
    expect(copyOf(pack, "retrieval_depth")).toEqual(copyOf(builtin, "retrieval_depth"));
    expect(pack.guidance.toolDescription).toBe(builtin.guidance.toolDescription);
    expect(pack.decomposer.system).toBe(builtin.decomposer.system);
  });

  test("单文件覆盖 guidance，不动其余提示词项", async () => {
    await writeProjectFile("guidance/retain_nudge.md", "新的催记文案。\n");
    const builtin = getBuiltinPromptPack();
    const pack = loadPromptPack({ cwd: tempDir, globalDir: join(tempDir, "global-missing") });

    expect(pack.guidance.retainNudgeText).toBe("新的催记文案。");
    expect(pack.guidance.toolDescription).toBe(builtin.guidance.toolDescription);
    expect(copyOf(pack, "action_family")).toEqual(copyOf(builtin, "action_family"));
  });

  test("显式 promptPack 路径压过项目层", async () => {
    await writeProjectFile("judge/retrieval_depth.md", "# Instructions\n项目层题面。\n");
    const explicit = join(tempDir, "custom-pack");
    await mkdir(join(explicit, "judge"), { recursive: true });
    await writeFile(join(explicit, "judge", "retrieval_depth.md"), "# Instructions\n显式包题面。\n", "utf8");

    const pack = loadPromptPack({
      cwd: tempDir,
      promptPack: explicit,
      globalDir: join(tempDir, "global-missing"),
    });
    expect(copyOf(pack, "retrieval_depth").instructions).toBe("显式包题面。");
  });

  test("没有覆盖文件时与内置包一致", () => {
    const builtin = getBuiltinPromptPack();
    const pack = loadPromptPack({ cwd: tempDir, globalDir: join(tempDir, "global-missing") });
    for (const question of JUDGE_QUESTIONS) {
      expect(copyOf(pack, question.id as JudgeQuestionId)).toEqual(copyOf(builtin, question.id as JudgeQuestionId));
    }
    expect(pack.recall).toEqual(builtin.recall);
    expect(pack.guidance).toEqual(builtin.guidance);
  });
});

describe("Markdown 解析", () => {
  test("支持二级标题与三级选项标题", () => {
    const parsed = parseJudgeFile(
      "## Instructions\n题面正文。\n\n## Criteria\n\n### recall\n判据一。\n\n### reflect\n判据二。\n",
    );
    expect(parsed.instructions).toBe("题面正文。");
    expect(parsed.criteria).toEqual({ recall: "判据一。", reflect: "判据二。" });
  });

  test("只有 Instructions 的文件不产生判据", () => {
    const parsed = parseJudgeFile("# Instructions\n仅题面。\n");
    expect(parsed.instructions).toBe("仅题面。");
    expect(parsed.criteria).toEqual({});
  });
});
