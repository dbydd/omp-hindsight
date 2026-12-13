import { describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { CONFIG_KEYS, CONFIG_SECTIONS, SPEC_VERSION, TOOL_ACTIONS } from "../ssot/spec.ts";
import { mergeConfigLayers, normalizeConfigLayer, parseConfig, readFirstConfigCandidate, saveProjectPatch } from "../src/core/config.ts";
import type { HindsightConfig } from "../src/core/types.ts";

const bank = (id = "vault") => ({
  id,
  bankId: `${id}-bank`,
  access: "read-write",
  retain: { scopes: "per_tag" },
});
const valid = (extra: Record<string, unknown> = {}) => ({
  baseUrl: "http://127.0.0.1:8888",
  banks: [bank()],
  ...extra,
});
const ok = (raw: unknown): HindsightConfig => {
  const result = parseConfig(raw, { role: "main" });
  if (!result.ok) throw new Error(JSON.stringify(result.problems));
  return result.config;
};
const bad = (raw: unknown) => {
  const result = parseConfig(raw, { role: "main" });
  if (result.ok) throw new Error("expected invalid config");
  return result.problems;
};

describe("new defaults and modes", () => {
  test("bare connection/banks config gets Phase 3 defaults", () => {
    const config = ok(valid());
    expect(config.routingMode).toBe("direct");
    expect(config.recallMode).toBe("subagent");
    expect(config.passiveTriggers).toEqual(["post-compaction"]);
    expect(config.passiveCadence).toBe("every-turn");
    expect(config.retainNudge).toBe(false);
    expect(config.recallModelRole).toBe("memory");
    expect(config.recallEffort).toBeUndefined();
    expect(config.recallSearchHints).toEqual([]);
    expect(config.recallFallback).toBe("programmatic");
  });

  test("every canonical mode and trigger is accepted", () => {
    for (const routingMode of ["direct", "hybrid", "judge"] as const) expect(ok(valid({ routingMode })).routingMode).toBe(routingMode);
    for (const recallMode of ["subagent", "programmatic", "judge", "off"] as const) expect(ok(valid({ recallMode })).recallMode).toBe(recallMode);
    expect(ok(valid({ passiveTriggers: ["context", "turn-end"] })).passiveTriggers).toEqual(["context", "turn-end"]);
  });

  test("recallMode off is retained as a hard disabled engine, not a cadence", () => {
    const config = ok(valid({ recallMode: "off" }));
    expect(config.recallMode).toBe("off");
    expect(config.passiveTriggers).toEqual(["post-compaction"]);
  });

  test("legacy constraint enums are still validated", () => {
    for (const access of ["read-only", "admin"]) {
      expect(bad(valid({ banks: [{ ...bank(), access }] })).map((p) => p.key)).toContain("banks[0].access");
    }
    for (const coldStart of ["always", "none"]) {
      expect(bad(valid({ banks: [{ ...bank(), recall: { coldStart } }] })).map((p) => p.key)).toContain("banks[0].recall.coldStart");
    }
    for (const tagsMatch of ["some", "none"]) {
      expect(bad(valid({ banks: [{ ...bank(), recall: { tagsMatch } }] })).map((p) => p.key)).toContain("banks[0].recall.tagsMatch");
    }
    for (const mode of ["sometimes", "always"]) {
      expect(bad(valid({ banks: [{ ...bank(), retain: { scopes: "per_tag", mode } }] })).map((p) => p.key)).toContain("banks[0].retain.mode");
    }
    expect(bad(valid({ recallBudget: "extreme" })).map((p) => p.key)).toContain("recallBudget");
    expect(bad(valid({ recallContextStrategy: "everything" })).map((p) => p.key)).toContain("recallContextStrategy");
    expect(bad(valid({ logLevel: "trace" })).map((p) => p.key)).toContain("logLevel");
  });

  test("deprecated pathMapping is reported exactly once", () => {
    const problems = bad(valid({ pathMapping: [] }));
    expect(problems.filter((p) => p.key === "pathMapping")).toHaveLength(1);
  });

  test("invalid canonical enums and trigger members are keyed errors", () => {
    expect(bad(valid({ routingMode: "guess" })).map((p) => p.key)).toContain("routingMode");
    expect(bad(valid({ recallMode: "magic" })).map((p) => p.key)).toContain("recallMode");
    expect(bad(valid({ passiveTriggers: ["startup"] })).map((p) => p.key)).toContain("passiveTriggers");
  });
});

describe("legacy cadence and trigger migration", () => {
  test.each([
    ["every-turn", "every-turn", ["context"]],
    ["every-n-turns", "every-n-turns", ["context"]],
    ["explicit-only", "every-turn", []],
  ] as const)("old recallMode %s migrates without storing the engine cadence", (legacy, cadence, triggers) => {
    const layer = normalizeConfigLayer(valid({ recallMode: legacy }));
    expect(layer.raw).not.toHaveProperty("recallMode");
    expect(layer.raw.passiveCadence).toBe(cadence);
    expect(layer.raw.passiveTriggers).toEqual(triggers);
    expect(layer.warnings.map((w) => w.key)).toContain("recallMode");
    const config = ok(valid({ recallMode: legacy }));
    expect(config.recallMode).toBe("subagent");
  });

  test("explicit passiveTriggers wins over cadence-implied context", () => {
    const layer = normalizeConfigLayer(valid({ recallMode: "every-n-turns", passiveTriggers: [] }));
    expect(layer.raw.passiveTriggers).toEqual([]);
    expect(layer.raw.passiveCadence).toBe("every-n-turns");
  });

  test("explicit legacy empty triggers win and map historical spellings", () => {
    expect(normalizeConfigLayer(valid({ recallTriggers: [] })).raw.passiveTriggers).toEqual([]);
    const layer = normalizeConfigLayer(valid({ recallTriggers: ["prompt", "interval", "turn-end", "bogus"] }));
    expect(layer.raw.passiveTriggers).toEqual(["context", "turn-end"]);
    expect(layer.warnings.some((w) => w.message.includes("bogus"))).toBe(true);
  });

  test("canonical trigger wins over legacy triggers in same layer", () => {
    const layer = normalizeConfigLayer(valid({ passiveTriggers: ["turn-end"], recallTriggers: ["context"] }));
    expect(layer.raw.passiveTriggers).toEqual(["turn-end"]);
  });

  test("legacy triggers do not enable a judge lane by themselves", () => {
    const config = ok(valid({ recallMode: "every-turn" }));
    expect(config.recallMode).toBe("subagent");
    expect(config.routingMode).toBe("direct");
  });
});

describe("layer merge and bank tombstones", () => {
  test("normalized global and project layers merge canonical over legacy, project over global", () => {
    const global = normalizeConfigLayer(valid({ recallMode: "programmatic", passiveTriggers: ["context"], routingMode: "hybrid" })).raw;
    const project = normalizeConfigLayer({ recallMode: "every-n-turns", recallEveryNTurns: 5 }).raw;
    const merged = mergeConfigLayers(global, project);
    expect(merged.recallMode).toBe("programmatic");
    expect(merged.passiveCadence).toBe("every-n-turns");
    expect(merged.recallEveryNTurns).toBe(5);
    expect(merged.passiveTriggers).toEqual(["context"]);
    expect(merged.routingMode).toBe("hybrid");
  });

  test("project empty passiveTriggers disables inherited legacy trigger", () => {
    const merged = mergeConfigLayers(
      normalizeConfigLayer(valid({ recallMode: "every-turn" })).raw,
      normalizeConfigLayer({ passiveTriggers: [] }).raw,
    );
    expect(merged.passiveTriggers).toEqual([]);
  });

  test("keyed banks merge and enabled:false tombstones remove inherited banks", () => {
    const global = valid({ banks: [bank("vault"), bank("archive")] });
    const project = { banks: [{ id: "archive", enabled: false }, { id: "vault", recall: { tags: ["x"] } }] };
    const merged = mergeConfigLayers(normalizeConfigLayer(global).raw, normalizeConfigLayer(project).raw);
    const config = ok(merged);
    expect(config.banks.map((b) => b.id)).toEqual(["vault"]);
    expect(config.banks[0]?.recall.tags).toEqual(["x"]);
  });

  test("ordinary arrays are replaced, objects merged", () => {
    const merged = mergeConfigLayers({ recallSearchHints: ["a"], retainContent: { a: 1 } }, { recallSearchHints: [] });
    expect(merged.recallSearchHints).toEqual([]);
    expect(merged.retainContent).toEqual({ a: 1 });
  });

  test("missing observation scopes remains a merged-config error", () => {
    const raw = valid();
    (raw.banks[0] as { retain: Record<string, unknown> }).retain = {};
    expect(bad(raw).map((p) => p.key)).toContain("banks[0].retain.scopes");
  });

  test("standalone bank tombstones require only identity", () => {
    const config = ok({ baseUrl: "http://127.0.0.1:8888", banks: [{ id: "x", enabled: false }] });
    expect(config.banks).toEqual([]);
  });

  test("bank tombstones still reject unknown keys and missing identity", () => {
    expect(bad({ baseUrl: "http://127.0.0.1:8888", banks: [{ id: "x", enabled: false, typo: true }] }).map((p) => p.key)).toContain("banks[0].typo");
    expect(bad({ baseUrl: "http://127.0.0.1:8888", banks: [{ enabled: false }] }).map((p) => p.key)).toContain("banks[0].id");
  });
});

describe("constraints and preserved spellings", () => {
  test("native recall controls reject invalid values", () => {
    expect(bad(valid({ recallModelRole: "" })).map((p) => p.key)).toContain("recallModelRole");
    expect(bad(valid({ recallModelRole: " " })).map((p) => p.key)).toContain("recallModelRole");
    expect(bad(valid({ recallEffort: "max" })).map((p) => p.key)).toContain("recallEffort");
    expect(bad(valid({ recallSearchHints: [1] })).map((p) => p.key)).toContain("recallSearchHints");
    expect(bad(valid({ recallFallback: "judge" })).map((p) => p.key)).toContain("recallFallback");
    expect(ok(valid({ recallModelRole: "inherit", recallEffort: "hi", recallSearchHints: ["focus"], recallFallback: "diagnostic" }))).toMatchObject({
      recallModelRole: "inherit", recallEffort: "hi", recallSearchHints: ["focus"], recallFallback: "diagnostic",
    });
  });

  test("editor $schema is accepted without runtime behavior", () => {
    expect(ok(valid({ $schema: "./hindsight.schema.json" })).schema).toBeUndefined();
  });

  test("old nonrouting tuning keys and reserved shaping keys remain accepted", () => {
    const config = ok(valid({
      recallBudget: "high", recallContextTurns: 3, recallRerankJudge: false, recallInjectJudge: false,
      recallEveryNTurns: 7, recallMinIntervalMs: 123, autoRecallTypes: ["world"],
      retainContent: { anything: true }, toolFilter: [1], strip: "x", persistDisplay: false,
    }));
    expect(config.recallBudget).toBe("high");
    expect(config.recallRerankCandidateLimit).toBe(20);
  });

  test("legacy profile preserves judge routing/recall and bounded subagent retrieval", () => {
    const config = ok(valid({
      routingMode: "judge", recallMode: "judge", passiveTriggers: ["context"], passiveCadence: "every-turn",
      recallInSubagents: true, retainNudge: true,
    }));
    expect(config).toMatchObject({ routingMode: "judge", recallMode: "judge", recallInSubagents: true, retainNudge: true });
  });

  test("all TOOL_ACTIONS and CONFIG_KEYS machine metadata stay registered", () => {
    expect(Object.keys(TOOL_ACTIONS)).toContain("nothing");
    expect(CONFIG_KEYS.routingMode?.values).toEqual(["direct", "hybrid", "judge"]);
    expect(CONFIG_KEYS.passiveTriggers?.values).toContain("post-compaction");
    expect(CONFIG_KEYS.recallModelRole?.default).toBe("memory");
    for (const key of ["$schema", "recallModelRole", "recallEffort", "recallSearchHints", "recallFallback"]) {
      expect(CONFIG_KEYS[key]?.section).toBe(key === "$schema" ? "core" : "recall");
    }
  });
});

describe("generated JSON Schema", () => {
  test("matches CONFIG_KEYS and validates root and bank shapes", async () => {
    const schema = JSON.parse(await readFile(join(import.meta.dir, "..", "hindsight.schema.json"), "utf8")) as {
      $schema?: string;
      description?: string;
      additionalProperties?: unknown;
      required?: unknown;
      properties: Record<string, { items?: { required?: unknown; additionalProperties?: unknown } }>;
    };
    expect(schema).toMatchObject({ $schema: "https://json-schema.org/draft/2020-12/schema", additionalProperties: false });
    // Project override files patch a subset of keys before merging with the global config.
    expect(schema.required).toBeUndefined();
    expect(schema.description).toContain("`baseUrl` and `banks` are required in the merged global + project configuration");
    expect(schema.properties.banks?.items?.required).toEqual(["id"]);
    expect(schema.properties.banks?.items?.additionalProperties).toBe(false);
    const serialized = JSON.stringify(schema);
    for (const expected of [
      '"recallModelRole":{"type":"string","minLength":1,"default":"memory","description":',
      '"recallEffort":{"type":"string","enum":["lo","med","hi"]',
      '"recallFallback":{"type":"string","default":"programmatic","enum":["programmatic","diagnostic"]',
      '"additionalProperties":false',
      '"oneOf":[{"type":"string","enum":["per_tag","combined","all_tags","all_tags_strict"]},{"type":"array","minItems":1,"items":{"type":"array","minItems":1,"items":{"type":"string","minLength":1}}}]',
    ]) expect(serialized).toContain(expected);
    expect(serialized).toContain(SPEC_VERSION);
    for (const key of Object.keys(CONFIG_KEYS).filter((key) => !key.startsWith("banks[]."))) expect(serialized).toContain(`"${key}"`);
    for (const section of CONFIG_SECTIONS) expect(Object.values(CONFIG_KEYS).some((spec) => spec.section === section)).toBe(true);
    const configDoc = await readFile(join(import.meta.dir, "..", "docs", "generated", "config.md"), "utf8");
    expect(configDoc).toContain("subagent \\| programmatic \\| judge \\| off");
  });
});

describe("file discovery", () => {
  test("first present candidate wins and absent candidates are inert missing", async () => {
    const root = await mkdtemp(join(tmpdir(), "hindsight-discovery-"));
    expect(await readFirstConfigCandidate([join(root, "a.json"), join(root, "b.json")])).toEqual({ status: "missing" });
    const first = join(root, "a.jsonc");
    const second = join(root, "b.json");
    await writeFile(first, "{ invalid", "utf8");
    await writeFile(second, JSON.stringify(valid()), "utf8");
    const result = await readFirstConfigCandidate([first, second]);
    expect(result.status).toBe("invalid");
    if (result.status === "invalid") expect(result.path).toBe(first);
  });
});

describe("project patch saving", () => {
  test("saveProjectPatch writes only the new preferred JSON seeded from active raw alias object", async () => {
    const root = await mkdtemp(join(tmpdir(), "hindsight-config-"));
    const alias = join(root, ".omp", "hindsight-omp.jsonc");
    const preferred = join(root, ".omp", "omp-hindsight.json");
    const activeRaw = {
      baseUrl: "http://127.0.0.1:8888",
      editorOnly: "keep-me",
      banks: [{ id: "vault", enabled: false }, bank()],
    };
    await mkdir(join(root, ".omp"), { recursive: true });
    await writeFile(alias, JSON.stringify(activeRaw), "utf8");
    await saveProjectPatch(preferred, activeRaw, { routingMode: "hybrid", banks: [{ id: "vault", recall: { tags: ["p"] } }] });
    const written = JSON.parse(await readFile(preferred, "utf8")) as Record<string, unknown>;
    expect(written.editorOnly).toBe("keep-me");
    expect(written.routingMode).toBe("hybrid");
    expect(written.banks).toContainEqual(expect.objectContaining({ id: "vault", enabled: false }));
    expect(await readFile(alias, "utf8")).toBe(JSON.stringify(activeRaw));
  });
});
