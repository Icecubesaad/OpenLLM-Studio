/**
 * Single test to see raw OpenRouter response
 */

import { ToolExecutor } from './ToolExecutor.test';
import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';

const colors = {
  reset: '\x1b[0m',
  green: '\x1b[32m',
  red: '\x1b[31m',
  yellow: '\x1b[33m',
  blue: '\x1b[34m',
  cyan: '\x1b[36m',
  gray: '\x1b[90m',
};

const TOOLS = [
  {
    type: "function",
    function: {
      name: "write_file",
      description: "Create a new file with the given content.",
      parameters: {
        type: "object",
        properties: {
          path: { type: "string", description: "Relative path to the file" },
          content: { type: "string", description: "Complete file content" },
          description: { type: "string", description: "Brief description" }
        },
        required: ["path", "content"]
      }
    }
  }
];

const SYSTEM_PROMPT = `You are a coding agent. You write files immediately.

RULES:
1. Call write_file to create files
2. Tool results starting with "✅ Created" mean SUCCESS
3. Be direct and efficient`;

async function test() {
  const apiKey = process.argv[2] || process.env.OPENROUTER_API_KEY;
  const modelId = 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free';

  if (!apiKey) {
    console.error('Usage: tsx test-single-openrouter.ts YOUR_API_KEY');
    process.exit(1);
  }

  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'test-'));
  const executor = new ToolExecutor(workspace);

  console.log(`${colors.blue}Testing OpenRouter with ${modelId}${colors.reset}\n`);

  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: 'Create utils.js with an add function, then add a subtract function to it' },
  ];

  console.log(`${colors.cyan}📤 REQUEST:${colors.reset}`);
  console.log(JSON.stringify({
    model: modelId,
    messages,
    tools: TOOLS,
    temperature: 0.3,
  }, null, 2));
  console.log();

  const response = await fetch('https://openrouter.ai/api/v1/chat/completions', {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      model: modelId,
      messages,
      tools: TOOLS,
      temperature: 0.3,
    }),
  });

  const data = await response.json();

  console.log(`${colors.cyan}📥 RAW RESPONSE:${colors.reset}`);
  console.log(JSON.stringify(data, null, 2));
  console.log();

  if (data.choices && data.choices[0]) {
    const message = data.choices[0].message;
    console.log(`${colors.yellow}PARSED:${colors.reset}`);
    console.log(`Content: ${message.content || '(none)'}`);
    console.log(`Tool calls: ${message.tool_calls ? JSON.stringify(message.tool_calls, null, 2) : '(none)'}`);
  }

  // Cleanup
  fs.rmSync(workspace, { recursive: true, force: true });
}

test().catch(console.error);
