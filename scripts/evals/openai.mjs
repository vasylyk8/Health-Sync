// Asks ChatGPT's API a question with the KROK connector attached (Responses API MCP tool).
import OpenAI from 'openai';

const client = new OpenAI();

export async function askOpenAI(question, mcpUrl, options = {}) {
  const label = (options.name ?? 'health_sync').replace(/-/g, '_');
  const model = process.env.OPENAI_EVAL_MODEL ?? 'gpt-6.2-sol';
  const response = await client.responses.create({
    model,
    tools: [{ type: 'mcp', server_label: label, server_url: mcpUrl, require_approval: 'never' }],
    instructions: options.system ?? "You are answering questions about the user's Apple Health workouts using the health_sync tools. Answer with the number requested.",
    input: question,
  });
  options.meter?.add('openai', response.model ?? model, response.usage);
  const toolCalls = (response.output ?? []).filter((o) => o.type === 'mcp_call').map((o) => o.name);
  return { text: response.output_text ?? '', toolCalls };
}
