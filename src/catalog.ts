import { readdir, readFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { Ajv, type ValidateFunction } from "ajv";
import type { Json, WorkflowContext } from "./types.ts";
import { errorText, jsonValue } from "./types.ts";

export interface AgentDefinition {
  name: string;
  description: string;
  model: string;
  tools: string[];
  disabledExtensions: string[];
  instructions: string;
}
export interface WorkflowDefinition {
  name: string;
  description: string;
  inputSchema: object | boolean;
  outputSchema: object | boolean;
  retainChildren: boolean;
  input: ValidateFunction;
  output: ValidateFunction;
  execute: (ctx: WorkflowContext, args: Json) => unknown;
}
const key = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const defaultLimit = 8;
export const defaultHome = () => join(homedir(), ".pi", "agent", "shepard");
const ajv = new Ajv();
function schema(value: unknown): ValidateFunction {
  if (typeof value !== "boolean" && (!value || typeof value !== "object" || Array.isArray(value)))
    throw new Error("schema must be an object or boolean");
  jsonValue(value);
  // A fresh validator avoids cross-module $id collisions; its registry owns local IDs and anchors.
  const compiler = new Ajv({ strict: false, allErrors: true, ownProperties: true });
  compiler.addSchema(value);
  // addSchema stores the original value in schemas, including boolean and $id-bearing schemas.
  const root = Object.values(compiler.schemas).find((entry) => entry?.schema === value)!;
  const uri = compiler.opts.uriResolver;
  const rootUri = uri.serialize({ ...uri.parse(root.baseId), fragment: undefined });
  const followed = new Set<string>();
  // Read raw local targets: getSchema() can collapse a $ref-only target before policy sees it.
  const target = (ref: string): { node: unknown; baseId: string } | undefined => {
    const local = root.localRefs?.[ref];
    if (local !== undefined) return { node: local, baseId: root.baseId };
    const registered = compiler.schemas[ref] ?? compiler.refs[ref];
    if (typeof registered === "string") return target(registered);
    if (registered) return { node: registered.schema, baseId: registered.baseId };
    if (ref === rootUri) return { node: value, baseId: root.baseId };
    const parsed = uri.parse(ref);
    if (!parsed.fragment?.startsWith("/")) return;
    const document = target(uri.serialize({ ...parsed, fragment: undefined }));
    if (!document) return;
    let { node, baseId } = document;
    for (const part of parsed.fragment.slice(1).split("/")) {
      const key = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~");
      if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) return;
      node = (node as Record<string, unknown>)[key];
      // Match Ajv getJsonPointer's PREVENT_SCOPE_CHANGE rules for pointer-container segments.
      if (
        !["properties", "patternProperties", "enum", "dependencies", "definitions"].includes(key) &&
        node &&
        typeof node === "object" &&
        "$id" in node &&
        typeof node.$id === "string"
      )
        baseId = uri.resolve(baseId, node.$id);
    }
    return { node, baseId };
  };
  const visit = (node: unknown, baseId: string): void => {
    if (!node || typeof node !== "object") return;
    const record = node as Record<string, unknown>;
    if (typeof record.$ref === "string" && !record.$ref.startsWith("#"))
      throw new Error("only local schema references are supported");
    if (record.$schema !== undefined && record.$schema !== "http://json-schema.org/draft-07/schema#")
      throw new Error("schemas must use JSON Schema Draft-07");
    if (record.format !== undefined) throw new Error("unsupported schema format: " + JSON.stringify(record.format));
    if (record.$async) throw new Error("asynchronous schemas are unsupported");
    if (typeof record.$ref === "string") {
      const ref = uri.resolve(baseId, record.$ref);
      if (!followed.has(ref)) {
        followed.add(ref);
        const resolved = target(ref);
        if (resolved) visit(resolved.node, resolved.baseId);
      }
    }
    const descend = (child: unknown) => {
      const id = child && typeof child === "object" && "$id" in child ? child.$id : undefined;
      visit(child, typeof id === "string" ? uri.resolve(baseId, id) : baseId);
    };
    // Visit Draft-07 subschemas, not data in const/enum/default or property names.
    for (const keyword of [
      "additionalProperties",
      "additionalItems",
      "contains",
      "propertyNames",
      "if",
      "then",
      "else",
      "not",
    ])
      descend(record[keyword]);
    for (const keyword of ["allOf", "anyOf", "oneOf", "items"]) {
      const nested = record[keyword];
      if (Array.isArray(nested)) nested.forEach(descend);
      else descend(nested);
    }
    for (const keyword of ["properties", "patternProperties", "definitions", "dependencies"]) {
      const nested = record[keyword];
      if (nested && typeof nested === "object")
        Object.values(nested).forEach((value) => {
          if (!Array.isArray(value)) descend(value);
        });
    }
  };
  visit(value, root.baseId);
  const validator = compiler.compile(value);
  // Ajv captures $async at registration; getter-backed schemas can change before policy traversal.
  if ("$async" in validator) throw new Error("asynchronous schemas are unsupported");
  return validator;
}
/** Apply a compiled schema and throw a labeled diagnostic on mismatch. */
export function validate(validator: ValidateFunction, value: unknown, label: string): void {
  if (!validator(value)) throw new Error(label + ": " + ajv.errorsText(validator.errors));
}
async function entries(path: string) {
  try {
    return await readdir(path, { withFileTypes: true });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return [];
    throw error;
  }
}
/** Discover installed definitions without migration, reporting per-definition errors. */
export class Catalog {
  readonly home: string;
  readonly checkModel: (model: string) => void;
  constructor(home: string, checkModel: (model: string) => void) {
    this.home = home;
    this.checkModel = checkModel;
  }
  async limit(): Promise<number> {
    const path = join(this.home, "settings.json");
    try {
      const data = JSON.parse(await readFile(path, "utf8"));
      if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("expected settings object");
      const limit = data.maxConcurrentChildren === undefined ? defaultLimit : data.maxConcurrentChildren;
      if (!Number.isSafeInteger(limit) || limit < 1)
        throw new Error("maxConcurrentChildren must be a positive integer");
      return limit;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return defaultLimit;
      throw new Error(path + ": " + errorText(error));
    }
  }
  async agents() {
    const agents = new Map<string, AgentDefinition>();
    const diagnostics: { path: string; error: string }[] = [];
    for (const file of await entries(join(this.home, "agents"))) {
      if ((!file.isFile() && !file.isSymbolicLink()) || !file.name.endsWith(".json")) continue;
      const path = join(this.home, "agents", file.name);
      try {
        const agent = await this.loadAgent(file.name.slice(0, -5), path);
        agents.set(agent.name, agent);
      } catch (error) {
        diagnostics.push({ path, error: errorText(error) });
      }
    }
    return { agents, diagnostics };
  }
  async workflows() {
    const workflows = new Map<string, WorkflowDefinition>();
    const diagnostics: { path: string; error: string }[] = [];
    for (const file of await entries(join(this.home, "workflows"))) {
      if ((!file.isDirectory() && !file.isSymbolicLink()) || !key.test(file.name)) continue;
      const path = join(this.home, "workflows", file.name, "workflow.mjs");
      try {
        workflows.set(file.name, await this.loadWorkflow(file.name, path));
      } catch (error) {
        diagnostics.push({ path, error: errorText(error) });
      }
    }
    return { workflows, diagnostics };
  }
  async agent(name: string): Promise<AgentDefinition> {
    const path = join(this.home, "agents", name + ".json");
    try {
      return await this.loadAgent(name, path);
    } catch (error) {
      throw new Error("Unavailable agent " + name + ": " + path + ": " + errorText(error), { cause: error });
    }
  }
  private async loadAgent(name: string, path: string): Promise<AgentDefinition> {
    if (!key.test(name)) throw new Error("name must be kebab-case");
    const data = JSON.parse(await readFile(path, "utf8"));
    if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("expected agent object");
    for (const field of ["name", "description", "model", "instructions"])
      if (typeof data[field] !== "string") throw new Error(field + " must be text");
    if (data.name !== name) throw new Error("agent name must match filename");
    if (!/^[^/\s]+\/.+/.test(data.model)) throw new Error("model must identify provider/id");
    if (!Array.isArray(data.tools) || !data.tools.every((v: unknown) => typeof v === "string"))
      throw new Error("tools must be an array of native Pi selection entries");
    const { disabledExtensions = [] } = data;
    if (
      !Array.isArray(disabledExtensions) ||
      !disabledExtensions.every((v: unknown) => typeof v === "string" && v.trim())
    )
      throw new Error("disabledExtensions must be an array of nonblank strings");
    this.checkModel(data.model);
    return { ...data, disabledExtensions: disabledExtensions.map((v: string) => v.trim()) };
  }
  async workflow(name: string): Promise<WorkflowDefinition> {
    const path = join(this.home, "workflows", name, "workflow.mjs");
    try {
      return await this.loadWorkflow(name, path);
    } catch (error) {
      throw new Error("Unavailable workflow " + name + ": " + path + ": " + errorText(error), { cause: error });
    }
  }
  private async loadWorkflow(name: string, path: string): Promise<WorkflowDefinition> {
    if (!key.test(name)) throw new Error("workflow name must be kebab-case");
    // Normal Node imports intentionally retain Node's module cache and host authority.
    const module = await import(pathToFileURL(path).href);
    const { description, default: execute, inputSchema, outputSchema } = module;
    if (typeof description !== "string" || typeof execute !== "function")
      throw new Error("workflow requires text description and default function");
    const input = schema(inputSchema),
      output = schema(outputSchema);
    const retainChildren: unknown = module.retainChildren;
    if (typeof retainChildren !== "boolean" && Object.hasOwn(module, "retainChildren"))
      throw new Error("workflow retainChildren export must be boolean");
    return {
      name,
      description,
      inputSchema,
      outputSchema,
      retainChildren: retainChildren === true,
      input,
      output,
      execute,
    };
  }
}
