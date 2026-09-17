import { randomUUID } from "node:crypto";
import * as fs from "node:fs";
import { join, resolve } from "node:path";
import { Ajv, type AnySchema } from "ajv";
import { Type, type Static, type TSchema } from "typebox";

export const MAX_BYTES = 128 * 1024;
export const idPattern = "^[a-zA-Z0-9_-]{1,64}$";
export const idRegex = new RegExp(idPattern);
const ajv = new Ajv({ strict: true, allErrors: true });
export type Schema = Record<string, unknown> | TSchema;
const childStateSchema = Type.Object(
  {
    activity: Type.Union([
      Type.Literal("ready"),
      Type.Literal("working"),
      Type.Literal("idle"),
      Type.Literal("blocked"),
      Type.Literal("closed"),
      Type.Literal("error"),
    ]),
    at: Type.Number(),
    session: Type.Optional(Type.String()),
    error: Type.Optional(Type.String()),
  },
  { additionalProperties: false },
);
export type ChildState = Static<typeof childStateSchema>;

export function readChildState(dir: string): ChildState | undefined {
  const value = optionalJSON<ChildState>(join(dir, "child.json"));
  if (value !== undefined) validate(childStateSchema, value);
  return value;
}
export const stringSchema = Type.String({ minLength: 1, maxLength: 32000 });
const idSchema = Type.String({ pattern: idPattern });
export const idsSchema = Type.Array(idSchema, { uniqueItems: true });
const schemaSchema = Type.Record(Type.String(), Type.Unknown());
const agentSchema = Type.Object(
  {
    instructions: stringSchema,
    model: Type.String({ pattern: "^[^/\\s]+/[^\\s]+$" }),
    tools: idsSchema,
    extensions: Type.Optional(Type.Array(stringSchema, { uniqueItems: true })),
  },
  { additionalProperties: false },
);
export type Agent = Static<typeof agentSchema>;
const workflowSchema = Type.Object(
  {
    agent: stringSchema,
    prompt: stringSchema,
    input: schemaSchema,
    output: schemaSchema,
  },
  { additionalProperties: false },
);
export type Workflow = Static<typeof workflowSchema>;
const configSchema = Type.Object(
  {
    permissionExtension: stringSchema,
    agents: Type.Record(Type.String(), agentSchema, { minProperties: 1, propertyNames: { pattern: idPattern } }),
    workflows: Type.Record(Type.String(), workflowSchema, { propertyNames: { pattern: "^[a-z][a-z0-9_]{0,31}$" } }),
  },
  { additionalProperties: false },
);
export type Config = Static<typeof configSchema>;
const assignmentSchema = Type.Object(
  {
    id: idSchema,
    parentSession: idSchema,
    cwd: stringSchema,
    agentName: idSchema,
    agent: agentSchema,
    task: stringSchema,
    output: Type.Unsafe<Schema>({ type: "object" }),
    workflow: Type.Optional(stringSchema),
  },
  { additionalProperties: false },
);
export type Assignment = Static<typeof assignmentSchema>;

export function readAssignment(dir: string): Assignment {
  const value = readJSON<Assignment>(join(dir, "assignment.json"));
  validate(assignmentSchema, value);
  return value;
}

export function validateSchema(schema: Schema): void {
  ajv.compile(schema as AnySchema);
}

export function validate(schema: Schema, value: unknown): void {
  const check = ajv.compile(schema as AnySchema);
  if (!check(value)) throw new Error(ajv.errorsText(check.errors));
  boundedJSON(value);
}

export function boundedJSON(value: unknown): string {
  const text = JSON.stringify(value);
  if (text === undefined || Buffer.byteLength(text) > MAX_BYTES)
    throw new Error("Invalid or oversized JSON (128 KiB limit)");
  return text;
}

export function readJSON<T>(file: string): T {
  const stat = fs.lstatSync(file);
  if (!stat.isFile() || stat.size > MAX_BYTES) throw new Error(`Not a bounded regular file: ${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as T;
  } catch (error) {
    throw new Error(`Could not read JSON from ${file}`, { cause: error });
  }
}

export function optionalJSON<T>(file: string): T | undefined {
  try {
    return readJSON<T>(file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}

export function privateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const stat = fs.lstatSync(dir);
  if (!stat.isDirectory() || (stat.mode & 0o077) !== 0 || (process.getuid && stat.uid !== process.getuid())) {
    throw new Error(`Expected an owned private directory: ${dir}`);
  }
}

// Publish complete files only: mailbox readers never see partial JSON.
export function writeJSON(file: string, value: unknown): void {
  const text = boundedJSON(value);
  const temp = `${file}.${randomUUID()}.tmp`;
  try {
    fs.writeFileSync(temp, text, { mode: 0o600, flag: "wx" });
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function validId(id: string): string {
  if (!idRegex.test(id)) throw new Error("Invalid identifier");
  return id;
}

export function mailbox(dir: string, name: string): string {
  const result = join(dir, validId(name));
  privateDir(result);
  return result;
}

export function post(dir: string, box: string, value: Record<string, unknown>): string {
  const folder = mailbox(dir, box);
  // One writer per mailbox. Persist ordering across same-tick posts, reloads and clock rollback.
  const last = fs
    .readdirSync(folder)
    .filter((name) => /^\d{16}-/.test(name))
    .sort()
    .at(-1);
  const sequence = Math.max(Date.now(), Number(last?.slice(0, 16) ?? 0) + 1);
  if (!Number.isSafeInteger(sequence)) throw new Error("Mailbox sequence exhausted");
  const id = `${String(sequence).padStart(16, "0")}-${randomUUID()}`;
  writeJSON(join(folder, `${id}.json`), { ...value, id });
  return id;
}

export function letters<T>(
  dir: string,
  box: string,
  options: { onError?: (file: string, error: unknown) => void; skip?: (id: string) => boolean } = {},
): Array<{ file: string; value: T }> {
  const folder = mailbox(dir, box);
  return fs
    .readdirSync(folder)
    .filter((name) => /^[a-zA-Z0-9_-]+\.json$/.test(name))
    .sort()
    .flatMap((name) => {
      const file = join(folder, name);
      try {
        const id = validId(name.slice(0, -5));
        if (options.skip?.(id)) return [];
        const value = readJSON<T>(file);
        if ((value as { id?: unknown })?.id !== id) throw new Error("Mailbox ID does not match filename");
        return [{ file, value }];
      } catch (error) {
        if (!options.onError) throw error;
        options.onError(file, error);
        return [];
      }
    });
}

export function readConfig(file: string): Config {
  const value = readJSON<Config>(file);
  validate(configSchema, value);
  for (const workflow of Object.values(value.workflows)) {
    if (!Object.hasOwn(value.agents, workflow.agent)) throw new Error(`Unknown workflow agent: ${workflow.agent}`);
    if (workflow.input.type !== "object" || workflow.input.additionalProperties !== false) {
      throw new Error("Workflow inputs must be object schemas with additionalProperties: false");
    }
    validateSchema(workflow.input);
    validateSchema(workflow.output);
  }
  return value;
}

export function agentAssignment(
  config: Config,
  name: string,
  task: string,
  parentSession: string,
  cwd: string,
): Assignment {
  if (!Object.hasOwn(config.agents, name)) throw new Error(`Unknown agent: ${name}`);
  validate(stringSchema, task);
  return {
    id: randomUUID(),
    parentSession: validId(parentSession),
    cwd: resolve(cwd),
    agentName: name,
    agent: config.agents[name],
    task,
    output: stringSchema,
  };
}

export function workflowAssignment(
  config: Config,
  name: string,
  input: unknown,
  parentSession: string,
  cwd: string,
): Assignment {
  if (!Object.hasOwn(config.workflows, name)) throw new Error(`Unknown workflow: ${name}`);
  const workflow = config.workflows[name];
  validate(workflow.input, input);
  const assignment = agentAssignment(
    config,
    workflow.agent,
    `${workflow.prompt}\n\nWorkflow input (JSON):\n${boundedJSON(input)}`,
    parentSession,
    cwd,
  );
  return { ...assignment, workflow: name, output: workflow.output };
}

const messageSchema = Type.Object(
  {
    id: idSchema,
    kind: Type.Union([Type.Literal("progress"), Type.Literal("question"), Type.Literal("guidance")]),
    text: stringSchema,
  },
  { additionalProperties: false },
);
export type Message = Static<typeof messageSchema>;

export function validateMessage(value: Message): void {
  validate(messageSchema, value);
}

export function complete(dir: string, assignment: Assignment, result: unknown): void {
  validate(assignment.output, result);
  const file = join(dir, "result.json");
  // Hard-link publication makes completion single-assignment even across processes.
  const temp = join(dir, `result-${randomUUID()}.tmp`);
  try {
    writeJSON(temp, { result, at: Date.now() });
    fs.linkSync(temp, file);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "EEXIST")
      throw new Error("Task already completed; use shepard_contact for further messages");
    throw error;
  } finally {
    fs.rmSync(temp, { force: true });
  }
}

export function summary(dir: string) {
  const assignment = readAssignment(dir);
  const result = optionalJSON<{ result: unknown; at: number }>(join(dir, "result.json"));
  const state = readChildState(dir);
  return {
    id: assignment.id,
    agent: assignment.agentName,
    workflow: assignment.workflow,
    task: result ? "complete" : "incomplete",
    activity: state && Date.now() - state.at < 15000 ? state.activity : "unknown",
    error: state?.error,
    session: state?.session,
    result: result?.result,
    placement: optionalJSON(join(dir, "placement.json")),
    launchError: optionalJSON(join(dir, "launch-error.json")),
    directory: dir,
  };
}
