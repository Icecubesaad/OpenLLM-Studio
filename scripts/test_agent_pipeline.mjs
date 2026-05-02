#!/usr/bin/env node
/**
 * Agent Pipeline Test Script
 * 
 * Tests the coding agent pipeline against a local llama-server instance.
 * Logs every step so you can see exactly what the model does.
 * 
 * Usage:
 *   1. Start OpenLLM Studio and load Qwen2.5-Coder-3B-Instruct
 *   2. node scripts/test_agent_pipeline.mjs
 */

import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_URL = 'http://127.0.0.1:12434';
const MODEL_NAME = 'qwen2.5-coder-3b-instruct';
const MAX_STEPS = 10;

// ─── System Prompt (exact copy from AgentChatPanel.tsx) ───
const SYSTEM_PROMPT = `You are a coding agent. You MUST use tools to do everything. You have: read_file, edit_file, write_file, run_command, search_code, list_directory, create_directory, delete_path, rename_path.

CRITICAL RULES (violating any = FAILURE):
- ALWAYS use a tool call. NEVER paste code directly in chat text. Use the tool calling format shown below.
- NEVER run echo, printf, or print commands. Tool results already confirm success.
- NEVER create directories unless the user asked for one.
- NEVER re-read a file you just wrote or edited — you already know its content.
- read_file BEFORE edit_file (edits fail if you have not read the file).
- write_file is ONLY for NEW files. If the file exists, use edit_file.
- One edit per tool call. Wait for the result before the next edit.
- For large files: create a minimal skeleton with write_file first, then add content with edit_file.
- If workspace is EMPTY, skip exploration — use write_file directly.
- Keep text output to ONE short sentence stating what you did. No paragraphs, no lists, no explanations.

Tool call format (use this EXACT format):
{"name": "tool_name", "arguments": {"path": "file.py", "content": "...", ...}}`;

// ─── Tools (simplified subset for testing) ───
const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'write_file',
      description: 'Create a NEW file only. Do NOT use this for existing files.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path for the new file' },
          content: { type: 'string', description: 'Complete file content' },
          description: { type: 'string', description: 'What this file contains' },
        },
        required: ['path', 'content', 'description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'edit_file',
      description: 'Edit an EXISTING file. You must read_file first to get the exact search string.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path to the file to edit' },
          search: { type: 'string', description: 'Exact text to find (must match exactly)' },
          replace: { type: 'string', description: 'Text to replace it with' },
          description: { type: 'string', description: 'What this edit does' },
        },
        required: ['path', 'search', 'replace', 'description'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Read the contents of a file.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path to the file' },
        },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'list_directory',
      description: 'List files and directories at a given path.',
      parameters: {
        type: 'object',
        properties: {
          path: { type: 'string', description: 'Path to the directory' },
        },
        required: ['path'],
      },
    },
  },
];

// ─── Mock Tool Executor ───
class MockToolExecutor {
  constructor(workspaceRoot) {
    this.workspaceRoot = workspaceRoot;
    this.files = {}; // in-memory filesystem
  }

  async executeTool(toolName, args) {
    switch (toolName) {
      case 'write_file': {
        const lineCount = args.content.split('\n').length;
        if (lineCount > 150) {
          return `Error: write_file content is ${lineCount} lines — too large (max 150). Break this into steps: 1. write_file with a minimal skeleton (~30 lines) 2. edit_file to add each section. Try again with a skeleton.`;
        }
        if (this.files[args.path]) {
          return `Error: File ${args.path} already exists — write_file is ONLY for NEW files. Use edit_file instead.`;
        }
        this.files[args.path] = args.content;
        return `File write PENDING for ${args.path} (${args.content.length} chars). Awaiting user approval.`;
      }
      case 'edit_file': {
        if (!this.files[args.path]) {
          return `Error: File ${args.path} does not exist. Use write_file to create it first.`;
        }
        if (!args.search) {
          return `Error: edit_file requires a "search" argument with the exact text to find. Read the file first to get the exact text.`;
        }
        const original = this.files[args.path];
        const searchIdx = original.indexOf(args.search);
        if (searchIdx === -1) {
          return `Error: Search string not found in ${args.path}. Read the file first to get the exact text. Current file:\n${original}`;
        }
        const replace = args.replace !== undefined ? args.replace : '';
        this.files[args.path] = original.slice(0, searchIdx) + replace + original.slice(searchIdx + args.search.length);
        return `Edit PENDING for ${args.path}. Awaiting user approval.`;
      }
      case 'read_file': {
        if (!this.files[args.path]) {
          return `Error: File ${args.path} does not exist.`;
        }
        return `[read_file: ${args.path}]\n${this.files[args.path]}`;
      }
      case 'list_directory': {
        const files = Object.keys(this.files).filter(f => f.startsWith(args.path));
        return files.length > 0 ? files.map(f => `📄 ${f}`).join('\n') : 'Empty directory';
      }
      default:
        return `Unknown tool: ${toolName}`;
    }
  }
}

// ─── Chat with streaming ───
async function chat(messages, tools) {
  const response = await fetch(`${BASE_URL}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL_NAME,
      messages,
      tools,
      tool_choice: 'auto',
      stream: true,
      temperature: 0.1,
      max_tokens: 8192,
    }),
  });

  if (!response.ok) {
    throw new Error(`HTTP ${response.status}: ${await response.text()}`);
  }

  let fullContent = '';
  let toolCalls = [];
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;

    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split('\n');
    buffer = lines.pop(); // keep incomplete line in buffer

    for (const line of lines) {
      if (!line.trim() || !line.startsWith('data: ')) continue;
      const data = line.slice(6).trim();
      if (data === '[DONE]') continue;

      try {
        const parsed = JSON.parse(data);
        const delta = parsed.choices?.[0]?.delta;
        if (delta?.content) {
          process.stdout.write(delta.content);
          fullContent += delta.content;
        }
        if (delta?.tool_calls) {
          for (const tc of delta.tool_calls) {
            const idx = tc.index ?? 0;
            if (!toolCalls[idx]) {
              toolCalls[idx] = { id: '', name: '', arguments: '' };
            }
            if (tc.id) toolCalls[idx].id = tc.id;
            if (tc.function?.name) toolCalls[idx].name = tc.function.name;
            if (tc.function?.arguments) toolCalls[idx].arguments += tc.function.arguments;
          }
        }
      } catch (e) {
        // ignore parse errors
      }
    }
  }

  console.log(); // newline after streaming
  
  // Filter out empty tool calls
  const structuredCalls = toolCalls.filter(tc => tc.name);
  
  // If no structured tool calls, try to recover from text (like AgentChatPanel does)
  if (structuredCalls.length === 0 && fullContent) {
    const recovered = recoverToolCallsFromText(fullContent);
    if (recovered.length > 0) {
      console.log(`\n[Recovered ${recovered.length} tool call(s) from text]`);
      return { content: fullContent, tool_calls: recovered };
    }
  }
  
  return { content: fullContent, tool_calls: structuredCalls };
}

// ─── Text-based tool call recovery (matches AgentChatPanel logic) ───
function recoverToolCallsFromText(text) {
  const recovered = [];
  let index = 0;
  
  // Strategy: try fenced blocks first, then XML, then bare JSON
  // Track what we've already recovered to avoid duplicates
  const seen = new Set();
  
  // Match fenced JSON blocks: ```json\n{...}\n```
  const fencedJsonRegex = /```json\n([\s\S]*?)\n```/g;
  let match;
  
  while ((match = fencedJsonRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object' && (parsed.name || parsed.tool)) {
        const toolName = parsed.name || parsed.tool;
        const args = parsed.arguments || parsed.args || parsed.parameters || {};
        const key = `${toolName}::${JSON.stringify(args).slice(0, 100)}`;
        if (!seen.has(key)) {
          seen.add(key);
          recovered.push({
            id: `text-tool-${Date.now()}-${index++}`,
            name: toolName,
            arguments: JSON.stringify(args),
          });
        }
      }
    } catch (e) {
      // Not valid JSON, skip
    }
  }
  
  // Also try XML-style tool calls: <tool_call>{...}</tool_call>
  const xmlRegex = /<tool_call>([\s\S]*?)<\/tool_call>/g;
  while ((match = xmlRegex.exec(text)) !== null) {
    try {
      const parsed = JSON.parse(match[1]);
      if (parsed && typeof parsed === 'object' && (parsed.name || parsed.tool)) {
        const toolName = parsed.name || parsed.tool;
        const args = parsed.arguments || parsed.args || parsed.parameters || {};
        const key = `${toolName}::${JSON.stringify(args).slice(0, 100)}`;
        if (!seen.has(key)) {
          seen.add(key);
          recovered.push({
            id: `text-tool-${Date.now()}-${index++}`,
            name: toolName,
            arguments: JSON.stringify(args),
          });
        }
      }
    } catch (e) {
      // Not valid JSON, skip
    }
  }
  
  // Try bare JSON objects (not in fences) - look for {"name": "tool_name", "arguments": {...}}
  // Only if we haven't found any fenced/XML calls (to avoid duplicates)
  if (recovered.length === 0) {
    const bareJsonRegex = /\{\s*"name"\s*:\s*"([^"]+)"\s*,\s*"arguments"\s*:\s*\{[\s\S]*?\}\s*\}/g;
    while ((match = bareJsonRegex.exec(text)) !== null) {
      try {
        const parsed = JSON.parse(match[0]);
        if (parsed && typeof parsed === 'object' && (parsed.name || parsed.tool)) {
          const toolName = parsed.name || parsed.tool;
          const args = parsed.arguments || parsed.args || parsed.parameters || {};
          const key = `${toolName}::${JSON.stringify(args).slice(0, 100)}`;
          if (!seen.has(key)) {
            seen.add(key);
            recovered.push({
              id: `text-tool-${Date.now()}-${index++}`,
              name: toolName,
              arguments: JSON.stringify(args),
            });
          }
        }
      } catch (e) {
        // Not valid JSON, skip
      }
    }
  }
  
  return recovered;
}

// ─── Main Test ───
async function main() {
  console.log('🚀 Agent Pipeline Test\n');
  console.log(`Model: ${MODEL_NAME}`);
  console.log(`Endpoint: ${BASE_URL}\n`);

  // Test prompt: create a simple React component
  const userPrompt = 'Create a simple React button component in src/Button.tsx with TypeScript. Just the component, no tests.';

  console.log(`📝 User: ${userPrompt}\n`);

  const executor = new MockToolExecutor('./test-workspace');
  const messages = [
    { role: 'system', content: SYSTEM_PROMPT },
    { role: 'user', content: userPrompt },
  ];

  let step = 0;
  const loopHistory = [];

  while (step < MAX_STEPS) {
    step++;
    console.log(`\n${'='.repeat(60)}`);
    console.log(`STEP ${step}`);
    console.log('='.repeat(60));

    console.log('\n🤖 Assistant: ');
    const result = await chat(messages, TOOLS);

    // Check for tool calls
    if (result.tool_calls.length === 0) {
      console.log('\n❌ No tool calls — agent is done or stuck.');
      break;
    }

    // Execute tools
    console.log(`\n🔧 Tool Calls: ${result.tool_calls.length}`);
    for (const tc of result.tool_calls) {
      let args;
      try {
        args = JSON.parse(tc.arguments);
      } catch (e) {
        console.log(`\n  ❌ ${tc.name}: Failed to parse arguments`);
        continue;
      }

      console.log(`\n  → ${tc.name}(${JSON.stringify(args).slice(0, 100)}...)`);
      const toolResult = await executor.executeTool(tc.name, args);
      console.log(`    Result: ${toolResult.slice(0, 200)}${toolResult.length > 200 ? '...' : ''}`);

      // Track for loop detection
      const primaryArg = args.path || args.command || args.query || '';
      loopHistory.push({ toolName: tc.name, primaryArg });

      // Add tool result to messages
      messages.push(
        { role: 'assistant', content: result.content, tool_calls: result.tool_calls.map(t => ({ id: t.id, type: 'function', function: { name: t.name, arguments: t.arguments } })) },
        { role: 'tool', content: toolResult, tool_call_id: tc.id }
      );
    }

    // Loop detection
    if (step > 2) {
      const seen = new Map();
      for (const entry of loopHistory) {
        const key = `${entry.toolName}::${entry.primaryArg}`;
        seen.set(key, (seen.get(key) || 0) + 1);
      }
      const loopKey = [...seen.entries()].find(([, count]) => count >= 3)?.[0];
      if (loopKey) {
        console.log(`\n⚠️  LOOP DETECTED: ${loopKey} repeated 3+ times`);
        break;
      }
    }
  }

  console.log('\n' + '='.repeat(60));
  console.log('📊 SUMMARY');
  console.log('='.repeat(60));
  console.log(`Steps: ${step}`);
  console.log(`Files created: ${Object.keys(executor.files).length}`);
  console.log(`\nFiles:`);
  for (const [path, content] of Object.entries(executor.files)) {
    console.log(`  ${path} (${content.split('\n').length} lines, ${content.length} chars)`);
  }

  // Show the created file
  if (Object.keys(executor.files).length > 0) {
    const [filePath, fileContent] = Object.entries(executor.files)[0];
    console.log(`\n📄 ${filePath}:`);
    console.log('-'.repeat(60));
    console.log(fileContent);
    console.log('-'.repeat(60));
  }

  console.log('\n✅ Test complete\n');
}

main().catch(err => {
  console.error('\n❌ Error:', err.message);
  process.exit(1);
});
