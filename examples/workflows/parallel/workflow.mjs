export const description =
  "Run independent reviews and return their explicit child outcomes.";
export const inputSchema = {
  type: "object",
  properties: { prompts: { type: "array", items: { type: "string" } } },
  required: ["prompts"],
  additionalProperties: false,
};
export const outputSchema = {
  type: "array",
  items: {
    type: "object",
    properties: {
      taskId: { type: "string" },
      status: { enum: ["completed", "failed", "stopped"] },
      response: { type: "string" },
      error: { type: "string" },
      cause: { type: "string" },
    },
    required: ["taskId", "status"],
    additionalProperties: false,
  },
};
export default async function (ctx, args) {
  return Promise.all(
    args.prompts.map((prompt, index) =>
      ctx.run(String(index), { agent: "reviewer", prompt }),
    ),
  );
}
