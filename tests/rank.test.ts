import { describe, expect, it } from "bun:test";
import {
  extractAnchors,
  filterByAnchors,
  reciprocalRankFusion,
  sharedAnchorCount,
  type ScoredCandidate,
} from "../src/core/rank.ts";

describe("reciprocalRankFusion", () => {
  it("merges candidates from multiple banks by local rank", () => {
    const candidates: ScoredCandidate[] = [
      { id: "c1", bankId: "coding", text: "Oracle connection pooling config", score: 0.95 },
      { id: "c2", bankId: "coding", text: "PostgreSQL transaction level", score: 0.75 },
      { id: "a1", bankId: "alexandria", text: "SDANet ablation analysis", score: 0.88 },
      { id: "a2", bankId: "alexandria", text: "Diffusion prior correction", score: 0.60 },
    ];

    const fused = reciprocalRankFusion(candidates, 60);
    expect(fused.length).toBe(4);
    // 每库第一名同权（1/61），第二名同权（1/62）；库间不再受 raw score 尺度影响。
    expect(fused.slice(0, 2).map((item) => item.id).sort()).toEqual(["a1", "c1"]);
    expect(fused.slice(2).map((item) => item.id).sort()).toEqual(["a2", "c2"]);
  });

  it("handles empty and single-candidate lists", () => {
    expect(reciprocalRankFusion([])).toEqual([]);
    const single: ScoredCandidate = { id: "1", bankId: "b", text: "sample", score: 1.0 };
    expect(reciprocalRankFusion([single])).toEqual([single]);
  });
});

describe("extractAnchors", () => {
  it("keeps English words of length 3+ and Chinese bigrams, dropping function words", () => {
    const anchors = extractAnchors("Oracle 驱动 timeout 与并发锁问题，如何配置");
    expect(anchors.has("oracle")).toBe(true);
    expect(anchors.has("timeout")).toBe(true);
    expect(anchors.has("驱动")).toBe(true);
    expect(anchors.has("并发")).toBe(true);
    // 虚词与单字不入锚点。
    expect(anchors.has("如何")).toBe(false);
    expect(anchors.has("the")).toBe(false);
    expect(anchors.has("驱")).toBe(false);
  });

  it("does not create bigrams across punctuation boundaries", () => {
    const anchors = extractAnchors("重排，配置");
    expect(anchors.has("重排")).toBe(true);
    expect(anchors.has("配置")).toBe(true);
    expect(anchors.has("排配")).toBe(false);
  });
});

describe("sharedAnchorCount & filterByAnchors", () => {
  const query = "hindsight judge recall 重排 配置 开关";
  const candidates = [
    { id: "relevant", text: "The judge pipeline in core/judge.ts is decomposer → decideCardinality → decideAction." },
    { id: "exact", text: "recall 重排 配置 开关 全部登记在 ssot/spec.ts。" },
    { id: "noise", text: "用户已创建 bankId 为 alexandria 的知识 bank。" },
    { id: "ocean", text: "WenHai outperforms eddy-resolving numerical models on all ocean variables." },
  ];

  it("counts shared content anchors", () => {
    expect(sharedAnchorCount(query, candidates[0]!.text)).toBeGreaterThanOrEqual(1);
    expect(sharedAnchorCount(query, candidates[2]!.text)).toBe(0);
    expect(sharedAnchorCount(query, candidates[3]!.text)).toBe(0);
  });

  it("drops candidates with no shared anchor", () => {
    const kept = filterByAnchors(candidates, query, 1).map((item) => item.id);
    expect(kept).toContain("relevant");
    expect(kept).toContain("exact");
    expect(kept).not.toContain("noise");
    expect(kept).not.toContain("ocean");
  });

  it("requires more anchors as the threshold rises", () => {
    const kept = filterByAnchors(candidates, query, 3).map((item) => item.id);
    expect(kept).toEqual(["exact"]);
  });

  it("treats a non-positive threshold as off", () => {
    expect(filterByAnchors(candidates, query, 0).length).toBe(candidates.length);
    expect(filterByAnchors(candidates, "", 1).length).toBe(0);
  });
});
