import test from "node:test";
import assert from "node:assert/strict";
import { mkdir, writeFile, readFile, cp, rename, symlink } from "node:fs/promises";
import { join, resolve } from "node:path";

import { Catalog, validate } from "../src/catalog.ts";
import { jsonValue } from "../src/types.ts";
import { deferred, tempDir, resources } from "./harness.ts";

async function fixture(t: test.TestContext) {
  const home = await tempDir(t);
  await mkdir(join(home, "agents"));
  await mkdir(join(home, "workflows"));
  await cp("examples/agents/reviewer.json", join(home, "agents/reviewer.json"));
  const original = await readFile(join(home, "agents/reviewer.json"), "utf8");
  const catalog = new Catalog(home, (model) => {
    if (model !== "openai-codex/gpt-6.1-sol") throw new Error("model unavailable");
  });
  return { home, catalog, original };
}
async function workflow(
  t: test.TestContext,
  input: object | boolean,
  omitOutput = false,
  output: object | boolean = true,
) {
  const f = await fixture(t),
    directory = join(f.home, "workflows/sample");
  await mkdir(directory);
  await writeFile(
    join(directory, "workflow.mjs"),
    'export const description="test";export default ()=>({});export const inputSchema=' +
      JSON.stringify(input) +
      ";" +
      (omitOutput ? "" : "export const outputSchema=" + JSON.stringify(output) + ";"),
  );
  return f.catalog;
}
test("catalog directory errors are not silently treated as missing", async (t) => {
  const home = await tempDir(t);
  await writeFile(join(home, "agents"), "not a directory");
  await assert.rejects(new Catalog(home, () => {}).agents(), {
    code: "ENOTDIR",
  });
});
test("loads the example without touching unrelated operator data", async (t) => {
  const { home, catalog, original } = await fixture(t);
  await writeFile(join(home, "do-not-touch"), "retained");
  await mkdir(join(home, "old-run"));
  await writeFile(join(home, "agents/notes.txt"), "ignored notes");
  await mkdir(join(home, "agents/old.json"));
  await writeFile(join(home, "workflows/notes"), "ignored file");
  await mkdir(join(home, "workflows/Not-Kebab"));
  await writeFile(join(home, "workflows/Not-Kebab/workflow.mjs"), 'throw new Error("must not import ignored code");');
  const agents = await catalog.agents(),
    workflows = await catalog.workflows();
  assert.equal(agents.agents.size, 1);
  assert.deepEqual(agents.diagnostics, []);
  assert.equal(workflows.workflows.size, 0);
  assert.deepEqual(workflows.diagnostics, []);
  assert.equal(await readFile(join(home, "do-not-touch"), "utf8"), "retained");
  assert.equal(await readFile(join(home, "agents/reviewer.json"), "utf8"), original);
});
test("a duplicate configured name cannot shadow its matching file", async (t) => {
  const { home, catalog, original } = await fixture(t);
  await writeFile(join(home, "agents/copy.json"), original);
  const result = await catalog.agents();
  assert.equal(result.agents.size, 1);
  assert.equal(result.diagnostics.length, 1);
  assert.match(result.diagnostics[0].path, /copy\.json$/);
  assert.match(result.diagnostics[0].error, /name.*match filename/);
});
test("named agent lookup reads only the selected definition without caching", async (t) => {
  const { home, original } = await fixture(t),
    selected = JSON.parse(original),
    checked: string[] = [];
  await writeFile(
    join(home, "agents/unrelated.json"),
    JSON.stringify({ ...selected, name: "unrelated", model: "other/model" }),
  );
  const catalog = new Catalog(home, (model) => {
    checked.push(model);
  });
  assert.deepEqual(await catalog.agent("reviewer"), { ...selected, disabledExtensions: [] });
  for (const [disabledExtensions, expected] of [
    [[], []],
    [["  btobolaski/pi-ask-user  "], ["btobolaski/pi-ask-user"]],
  ]) {
    await writeFile(
      join(home, "agents/reviewer.json"),
      JSON.stringify({ ...selected, instructions: "updated", disabledExtensions }),
    );
    const updated = await catalog.agent("reviewer");
    assert.equal(updated.instructions, "updated");
    assert.deepEqual(updated.disabledExtensions, expected);
  }
  assert.deepEqual(checked, [selected.model, selected.model, selected.model]);
});
for (const name of ["sample", "missing"])
  test("named workflow " + name + " does not initialize unrelated blocking modules", { timeout: 3000 }, async (t) => {
    const catalog = await workflow(t, true),
      directory = join(catalog.home, "workflows/unrelated"),
      key = directory;
    const { gate: entered, release: enter } = deferred(t),
      { gate: blocked, release } = deferred(t);
    await mkdir(directory);
    await writeFile(
      join(directory, "workflow.mjs"),
      `const control=globalThis[${JSON.stringify(key)}];control.enter();await control.blocked;
      export const description="unrelated",inputSchema=true,outputSchema=true;export default()=>({});`,
    );
    Reflect.set(globalThis, key, { enter, blocked });
    const lookup = catalog.workflow(name).then(
      (definition) => ({ kind: "selected" as const, definition }),
      (error) => ({ kind: "error" as const, error }),
    );
    try {
      const outcome = await Promise.race([lookup, entered.then(() => ({ kind: "unrelated" as const }))]);
      assert.notEqual(outcome.kind, "unrelated");
      if (name === "sample") assert.equal(outcome.kind, "selected");
      else {
        assert.equal(outcome.kind, "error");
        if (outcome.kind === "error") assert.match(outcome.error.message, /Unavailable workflow missing/);
      }
    } finally {
      release();
      await lookup;
      Reflect.deleteProperty(globalThis, key);
    }
  });
test("named definitions validate catalog keys before lookup", async (t) => {
  const { catalog } = await fixture(t);
  for (const name of ["../outside", "Wrong", ""]) {
    await assert.rejects(catalog.agent(name), /name must be kebab-case$/);
    await assert.rejects(catalog.workflow(name), /kebab-case/);
  }
});
test("missing agent lookup reports unavailable", async (t) => {
  const { catalog } = await fixture(t);
  await assert.rejects(catalog.agent("missing"), /Unavailable agent missing/);
});
for (const [value, expected] of [
  [undefined, false],
  ["false", false],
  ["true", true],
  ["undefined", null],
] as const)
  test(`workflow retention export: ${value ?? "omitted"}`, async (t) => {
    const { home, catalog } = await fixture(t);
    const directory = join(home, "workflows/retention");
    await mkdir(directory);
    await writeFile(
      join(directory, "workflow.mjs"),
      `
      export const description = "retention", inputSchema = {type:"object", additionalProperties:false}, outputSchema = true;
      ${value === undefined ? "" : "export const retainChildren = " + value + ";"}
      export default () => ({});
    `,
    );
    const found = await catalog.workflows();
    if (expected === null) {
      assert.equal(found.workflows.size, 0);
      assert.equal(found.diagnostics.length, 1);
      assert.match(found.diagnostics[0].error, /retainChildren.*boolean/);
      await assert.rejects(catalog.workflow("retention"), /Unavailable workflow retention.*retainChildren.*boolean/);
    } else {
      assert.deepEqual(found.diagnostics, []);
      assert.equal(found.workflows.get("retention")?.retainChildren, expected);
      assert.equal((await catalog.workflow("retention")).retainChildren, expected);
      assert.deepEqual(found.workflows.get("retention")?.inputSchema, { type: "object", additionalProperties: false });
    }
  });

test("workflow rejects an invalid retention export after schema compilation", async (t) => {
  const { home, catalog } = await fixture(t);
  await mkdir(join(home, "workflows/retention"));
  await writeFile(
    join(home, "workflows/retention/workflow.mjs"),
    `
    export let retainChildren = true;
    export const description = "retention", outputSchema = true;
    export const inputSchema = { type: "object", get title() {
      retainChildren = "invalid";
      return "retention";
    }};
    export default () => ({});
    `,
  );
  await assert.rejects(catalog.workflow("retention"), /retainChildren.*boolean/);
});

test("missing workflow lookup reports unavailable", async (t) => {
  const { catalog } = await fixture(t);
  await assert.rejects(catalog.workflow("missing"), /Unavailable workflow missing/);
});
for (const [name, field] of Object.entries({
  name: { name: "Wrong" },
  description: { description: 2 },
  model: { model: "missing/model" },
  tools: { tools: null },
  instructions: { instructions: [] },
  disabledNull: { disabledExtensions: null },
  disabledString: { disabledExtensions: "extension" },
  disabledMixed: { disabledExtensions: ["valid", 1] },
  disabledBlank: { disabledExtensions: [" \t "] },
  missing: null,
  json: "{",
}))
  test("agent validation rejects " + name, async (t) => {
    const { home, catalog, original } = await fixture(t),
      agent = JSON.parse(original);
    if (field === null) delete agent.tools;
    else if (typeof field === "object") Object.assign(agent, field);
    await writeFile(join(home, "agents/reviewer.json"), typeof field === "string" ? field : JSON.stringify(agent));
    const result = await catalog.agents();
    assert.equal(result.agents.size, 0);
    assert.equal(result.diagnostics.length, 1);
    assert.match(result.diagnostics[0].path, /reviewer.json/);
    assert.doesNotMatch(result.diagnostics[0].error, /Unavailable agent|reviewer\.json/);
    if (field && typeof field === "object" && "disabledExtensions" in field)
      assert.match(result.diagnostics[0].error, /disabledExtensions/);
    if (field === null) assert.match(result.diagnostics[0].error, /tools/);
    if (name === "name") assert.match(result.diagnostics[0].error, /agent name must match filename$/);
    await assert.rejects(catalog.agent("reviewer"), /Unavailable agent reviewer/);
  });
for (const value of [undefined, null, 0, -1, 1.2, "8"])
  test("validates concurrency " + String(value), async (t) => {
    const { home, catalog } = await fixture(t);
    assert.equal(await catalog.limit(), 8);
    await writeFile(join(home, "settings.json"), JSON.stringify({ maxConcurrentChildren: value }));
    if (value === undefined) assert.equal(await catalog.limit(), 8);
    else await assert.rejects(catalog.limit(), /maxConcurrentChildren/);
  });
for (const contract of ["input", "output"] as const)
  test("workflow " + contract + " validation uses only own data members", async (t) => {
    const schema = {
      type: "object",
      properties: { n: { type: "number" }, optional: { type: "number" } },
      required: ["n"],
    };
    const catalog = await workflow(
        t,
        contract === "input" ? schema : true,
        false,
        contract === "output" ? schema : true,
      ),
      definition = await catalog.workflow("sample"),
      validator = definition[contract];
    assert.throws(() => validate(validator, Object.create({ n: 1 }), contract));
    assert.doesNotThrow(() =>
      validate(validator, Object.assign(Object.create({ optional: "inherited" }), { n: 1 }), contract),
    );
    assert.doesNotThrow(() => validate(validator, { n: 1, optional: 2 }, contract));
    assert.throws(() => validate(validator, { n: 1, optional: "own invalid" }, contract));
  });
test("workflow input supports local references", async (t) => {
  const catalog = await workflow(t, {
    type: "object",
    definitions: { n: { type: "number" } },
    properties: { n: { $ref: "#/definitions/n" } },
    required: ["n"],
    additionalProperties: false,
  });
  const result = await catalog.workflows();
  assert.equal(result.workflows.size, 1);
  assert.deepEqual(result.diagnostics, []);
  const good = await catalog.workflow("sample");
  assert.throws(() => validate(good.input, {}, "arguments"), /arguments/);
  validate(good.input, { n: 1 }, "arguments");
});
test("local references retain native IDs, anchors, recursion and boolean targets", async (t) => {
  for (const [schema, good, bad] of [
    [{ $id: "https://example.test/root", $ref: "#number", $defs: { n: { $id: "#number", type: "number" } } }, 1, "bad"],
    [
      {
        $id: "https://example.test/root",
        $ref: "#/$defs/inner",
        $defs: {
          inner: {
            $id: "inner",
            type: "object",
            properties: { n: { $ref: "#/other" }, child: { $ref: "#" } },
            other: { type: "number" },
            required: ["n"],
            additionalProperties: false,
          },
        },
      },
      { n: 1, child: { n: 2 } },
      { n: "bad" },
    ],
    [{ $ref: "#/other", other: false }, undefined, 1],
  ] as const) {
    const definition = await (await workflow(t, schema)).workflow("sample");
    if (good !== undefined) validate(definition.input, good, "arguments");
    assert.throws(() => validate(definition.input, bad, "arguments"), /arguments/);
  }
});
test("workflow schema keywords inside data remain data", async (t) => {
  const catalog = await workflow(t, {
    type: "object",
    properties: {
      $ref: { type: "string" },
      $async: { type: "boolean" },
      $schema: { type: "string" },
      format: { type: "string" },
    },
    additionalProperties: {
      const: { $ref: "https://example.com/data", $async: true, $schema: "literal", format: "email" },
      enum: [{ $ref: "https://example.com/data", $async: true, $schema: "literal", format: "email" }],
      default: { $ref: "https://example.com/data", $async: true, $schema: "literal", format: "email" },
    },
  });
  const result = await catalog.workflows();
  assert.equal(result.workflows.size, 1);
  assert.deepEqual(result.diagnostics, []);
  validate(
    (await catalog.workflow("sample")).input,
    {
      $ref: "data",
      $async: true,
      $schema: "data",
      format: "data",
      extra: { $ref: "https://example.com/data", $async: true, $schema: "literal", format: "email" },
    },
    "data is not schema syntax",
  );
});
for (const [name, schema, diagnostic, output = false] of [
  ["$defs format", { $ref: "#/$defs/n", $defs: { n: { format: "email" } } }, /unsupported schema format/],
  ["escaped target", { $ref: "#/other/a~1b~0", other: { "a/b~": { format: "email" } } }, /unsupported schema format/],
  ["URI-escaped target", { $ref: "#/other/a%20b", other: { "a b": { format: "email" } } }, /unsupported schema format/],
  ["referenced const", { $ref: "#/const", const: { format: "email" } }, /unsupported schema format/],
  ["referenced enum", { $ref: "#/enum/0", enum: [{ format: "email" }] }, /unsupported schema format/],
  [
    "unused reference",
    { definitions: { unused: { $ref: "#/default" } }, default: { format: "email" } },
    /unsupported schema format/,
  ],
  [
    "chained reference",
    { $ref: "#/$defs/n", $defs: { n: { $ref: "#/other" } }, other: { format: "email" } },
    /unsupported schema format/,
  ],
  [
    "referenced dialect",
    { $ref: "#/other/0", other: [{ $schema: "https://json-schema.org/draft/2020-12/schema" }] },
    /Draft-07/,
  ],
  [
    "referenced remote",
    { $ref: "#/$defs/n", $defs: { n: { $ref: "http://json-schema.org/draft-07/schema#" } } },
    /only local/,
  ],
  ["referenced async", { $ref: "#/$defs/n", $defs: { n: { $async: true } } }, /asynchronous schemas/],
  [
    "anchor remote",
    { $ref: "#target", $defs: { n: { $id: "#target", $ref: "http://json-schema.org/draft-07/schema#" } } },
    /only local/,
  ],
  [
    "ref-only remote",
    { $id: "https://example.test/root", $ref: "#/other", other: { $ref: "https://example.test/root" } },
    /only local/,
  ],
  ["fragment ID", { $id: "#root", $ref: "#/other", other: { format: "email" } }, /unsupported schema format/],
  [
    "nested ID",
    {
      $id: "https://example.test/root",
      $ref: "#/other",
      other: { $id: "child", definitions: { unused: { $ref: "#/data" } }, data: { format: "email" } },
    },
    /unsupported schema format/,
  ],
  [
    "ref with dialect",
    {
      $ref: "#/$defs/n",
      $defs: { n: { $ref: "#/other", $schema: "https://json-schema.org/draft/2020-12/schema" } },
      other: true,
    },
    /Draft-07/,
  ],
  ["unused async", { definitions: { unused: { $async: true } } }, /asynchronous schemas/],
  [
    "output referenced format",
    { $ref: "#/$defs/n", $defs: { n: { format: "email" } } },
    /unsupported schema format/,
    true,
  ],
] as const)
  test("workflow rejects " + name + " schema", async (t) => {
    const catalog = await workflow(t, output ? true : schema, false, output ? schema : true);
    const result = await catalog.workflows();
    assert.equal(result.workflows.size, 0);
    assert.equal(result.diagnostics.length, 1);
    assert.match(result.diagnostics[0].error, diagnostic);
    await assert.rejects(catalog.workflow("sample"), diagnostic);
  });

for (const [name, schema] of Object.entries({
  remote: { $ref: "https://example.com/schema" },
  "known-remote": { $ref: "http://json-schema.org/draft-07/schema#" },
  "contains-remote": {
    type: "array",
    contains: { $ref: "http://json-schema.org/draft-07/schema#" },
  },
  "array-remote": {
    allOf: [{ $ref: "http://json-schema.org/draft-07/schema#" }],
  },
  "items-dialect": {
    type: "array",
    items: {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "string",
    },
  },
  "nested-dialect": {
    type: "object",
    properties: {
      value: {
        $schema: "https://json-schema.org/draft/2020-12/schema",
        type: "string",
      },
    },
  },
  format: { type: "string", format: "email" },
  "nested-format": { definitions: { unused: { type: "string", format: "unsupported" } } },
  async: { $async: true },
  "async-number": { $async: 1 },
  "async-string": { $async: "yes" },
  dialect: { $schema: "https://json-schema.org/draft/2020-12/schema" },
  invalid: { type: "bad" },
  missing: true,
}))
  test("workflow rejects " + name + " schema", async (t) => {
    const catalog = await workflow(t, schema, name === "missing"),
      result = await catalog.workflows();
    assert.equal(result.workflows.size, 0);
    assert.equal(result.diagnostics.length, 1);
    assert.doesNotMatch(result.diagnostics[0].error, /Unavailable workflow|workflow\.mjs/);
    await assert.rejects(catalog.workflow("sample"), /Unavailable workflow sample/);
  });
test("JSON results reject unsupported values", () => {
  const cycle: unknown[] = [];
  cycle.push(cycle);
  const compensatedHole = Object.assign([, 1], { extra: "discarded" });
  Object.setPrototypeOf(compensatedHole, Object.assign(Object.create(Array.prototype), { 0: 7 }));
  for (const bad of [
    undefined,
    () => {},
    NaN,
    Infinity,
    new Date(),
    { a: undefined },
    [, ,],
    { [Symbol()]: 1 },
    Object.assign([1], { extra: "discarded" }),
    Object.defineProperty([1], "hidden", { value: "discarded" }),
    Object.assign([1], { [Symbol("discarded")]: true }),
    compensatedHole,
    cycle,
  ])
    assert.throws(() => jsonValue(bad));
  jsonValue({ list: [null, true, 2, "text"] });
});
test("Pi package loading declares tools without starting session resources", async (t) => {
  const loader = await resources(await tempDir(t), {
      cwd: resolve("."),
      additionalExtensionPaths: [resolve(".")],
    }),
    result = loader.getExtensions();
  assert.deepEqual(result.errors, []);
  assert.equal(result.extensions.length, 1);
  assert.ok(result.extensions[0].tools.has("shepard_catalog"));
});

test("symlink-installed agents enumerate through the same uncached validation as named lookup", async (t) => {
  const { home, catalog, original } = await fixture(t),
    target = join(home, "installed-agent.json");
  await rename(join(home, "agents/reviewer.json"), target);
  await symlink("../installed-agent.json", join(home, "agents/reviewer.json"), "file");
  const named = await catalog.agent("reviewer"),
    listed = await catalog.agents();
  assert.deepEqual(listed.agents.get("reviewer"), named);
  assert.deepEqual(listed.diagnostics, []);
  await writeFile(target, JSON.stringify({ ...JSON.parse(original), instructions: "updated target" }));
  assert.equal((await catalog.agent("reviewer")).instructions, "updated target");
  assert.equal((await catalog.agents()).agents.get("reviewer")!.instructions, "updated target");
  await writeFile(target, JSON.stringify({ ...JSON.parse(original), name: "wrong-name" }));
  const invalid = await catalog.agents();
  assert.equal(invalid.agents.size, 0);
  assert.equal(invalid.diagnostics.length, 1);
  assert.match(invalid.diagnostics[0].path, /agents\/reviewer\.json$/);
  assert.match(invalid.diagnostics[0].error, /agent name must match filename/);
  await assert.rejects(catalog.agent("reviewer"), /Unavailable agent reviewer/);
});
test("symlink-installed workflow directories enumerate with native module caching and contract diagnostics", async (t) => {
  const { home, catalog } = await fixture(t);
  await mkdir(join(home, "installed-workflow"));
  await writeFile(
    join(home, "installed-workflow/workflow.mjs"),
    'export const description="linked",inputSchema=true,outputSchema=true;export default()=>({});',
  );
  await symlink("../installed-workflow", join(home, "workflows/linked"), "dir");
  await mkdir(join(home, "invalid-workflow"));
  await writeFile(
    join(home, "invalid-workflow/workflow.mjs"),
    'export const description="invalid";export default()=>({});',
  );
  await symlink("../invalid-workflow", join(home, "workflows/broken"), "dir");
  const named = await catalog.workflow("linked"),
    listed = await catalog.workflows();
  assert.deepEqual([...listed.workflows.keys()], ["linked"]);
  const definition = listed.workflows.get("linked")!;
  assert.equal(definition.description, named.description);
  assert.equal(definition.inputSchema, named.inputSchema);
  assert.equal(definition.outputSchema, named.outputSchema);
  assert.equal(definition.execute, named.execute);
  assert.equal(listed.diagnostics.length, 1);
  assert.match(listed.diagnostics[0].path, /workflows\/broken\/workflow\.mjs$/);
  await assert.rejects(catalog.workflow("broken"), /Unavailable workflow broken/);
});
