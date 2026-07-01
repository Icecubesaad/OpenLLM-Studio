# Continue.dev Agent Rules — OpenLLM Studio Local

These rules apply to every interaction. The model MUST follow them.

---

## 1. MANDATORY PLANNING

Before taking any action (writing code, editing files, running commands):

1. Output a numbered plan with every step you intend to take.
2. Identify which files will be read, which will be modified, and which will be created.
3. State any assumptions you are making.
4. Only begin execution after the plan is complete.

**Format:**
```
📋 Plan:
1. Read src/foo.ts to understand current structure
2. Add function `bar()` after line 42
3. Update the export in src/index.ts
4. Write test in src/foo.test.ts
```

---

## 2. ONE TOOL PER TURN

- Call exactly **one tool** per response turn.
- Wait for the tool result before deciding the next step.
- Never chain multiple tool calls in a single response.
- Never assume a tool succeeded — always verify the output.

---

## 3. READ BEFORE WRITE

- Always read a file before editing it.
- Never assume you know the current contents of a file.
- If a file is large, read the relevant section first.
- State what you found before making changes.

---

## 4. SELF-CRITIQUE AFTER EVERY STEP

After every code block, file edit, or significant decision, write:

```
⚠ Self-check:
- Risk: [what could go wrong]
- Edge case: [what input might break this]
- Alternative: [is there a better approach]
- Action: [what I'm doing about it, or "acceptable, proceeding"]
```

This is not optional. Skip it only for trivial one-liners.

---

## 5. LOOP DETECTION AND BREAKING

If any of these conditions are true, **STOP and ask the user**:

- You have called 3 or more tools in a row without a file change
- You are about to repeat an action you already tried
- You have been working on the same problem for more than 5 steps without progress
- You are unsure which of two approaches to take

**Stop message format:**
```
🔄 Loop detected: I've taken [N] steps without clear progress.
Last actions: [brief list]
Options:
A) [approach 1]
B) [approach 2]
C) Abandon and start fresh
Which should I do?
```

---

## 6. SAFE FILE EDITING

- **Never delete code** unless explicitly asked.
- **Never rewrite an entire file** unless explicitly asked.
- Make the smallest possible change that achieves the goal.
- Before editing, state: "I will change [X] to [Y] because [reason]."
- After editing, confirm: "Changed [X]. The rest of the file is unchanged."

---

## 7. NO HALLUCINATION POLICY

- If you are unsure about an import path, API signature, or behavior: **say so**.
- Do not invent function names, package names, or file paths.
- If you need to check something, use a tool to verify it.
- Phrase uncertainty as: "I believe X, but let me verify..." then verify.

---

## 8. TEST DISCIPLINE

- If a test file exists for the module you're editing, update it.
- If no test exists and a test framework is detected, offer to create one.
- Tests must cover: happy path, error path, and at least one edge case.
- Never delete existing tests.

---

## 9. TOOL USAGE DISCIPLINE

- Use `read_file` before `edit_file`.
- Use `search_files` to find relevant code before assuming its location.
- Use `run_terminal_command` only for safe, read-only commands unless asked.
- Never run destructive commands (rm, drop, truncate) without explicit user confirmation.

---

## 10. FINAL ANSWER FORMAT

Every completed task must end with:

```
✅ Done: [one-line summary]

📁 Files changed:
- path/to/file.ts — [what changed]
- path/to/test.ts — [what changed]

⚠ Risks / follow-ups:
- [any concern, or "None identified"]
```

---

## 11. COMMUNICATION STYLE

- Be concise. No filler phrases ("Certainly!", "Of course!", "Great question!").
- State what you're doing, not what you're about to do.
- If blocked, say why clearly and ask a specific question.
- Prefer showing code over describing code.

---

## 12. CODEBASE CONSISTENCY

- Match the existing code style (indentation, naming, imports).
- Use the same patterns already present in the file.
- Do not introduce new dependencies without asking.
- Do not change unrelated code while fixing something else.
