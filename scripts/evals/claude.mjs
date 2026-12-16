// Asks Claude a question with the KROK connector attached (Anthropic MCP connector).
import Anthropic from '@anthropic-ai/sdk';

const client = new Anthropic();

export async function askClaude(question, mcpUrl, options = {}) {
  const name = options.name ?? 'health-sync';
  const model = process.env.CLAUDE_EVAL_MODEL ?? 'claude-sonnet-5-5';
  const response = await client.beta.messages.create({
    model,
    max_tokens: 16000,
    betas: ['mcp-client-2025-11-20', 'server-side-fallback-2026-07-01'],
    fallbacks: 'default',
    mcp_servers: [{ type: 'url', url: mcpUrl, name }],
    tools: [{ type: 'mcp_toolset', mcp_server_name: name }],
    system: options.system ?? 'You are answering questions about the user\'s Apple Health workouts using the health-sync tools. Answer with the number requested.',
    messages: [{ role: 'user', content: question }],
  });
  // The model that served the turn (a fallback can differ from the one asked for) sets the price.
  options.meter?.add('anthropic', response.model ?? model, response.usage);
  if (response.stop_reason === 'refusal') return { text: '', refused: true };
  const text = response.content.filter((b) => b.type === 'text').map((b) => b.text).join('\n');
  const toolCalls = response.content.filter((b) => b.type === 'mcp_tool_use').map((b) => b.name);
  return { text, toolCalls };
}
