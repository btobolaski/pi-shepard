export const description =
  "Review a prompt with the installed reviewer and return its text as structured data.";
export const inputSchema = {
  type: "object",
  properties: { prompt: { type: "string" } },
  required: ["prompt"],
  additionalProperties: false,
};
export const outputSchema = {
  type: "object",
  properties: { response: { type: "string" } },
  required: ["response"],
  additionalProperties: false,
};
export default async function (ctx, args) {
  const outcome = await ctx.run("review", {
    agent: "reviewer",
    prompt: args.prompt,
  });
  if (outcome.status !== "completed")
    throw new Error(outcome.error ?? outcome.cause);
  return { response: outcome.response };
}
