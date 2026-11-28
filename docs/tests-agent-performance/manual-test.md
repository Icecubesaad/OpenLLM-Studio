# Manual Agent Performance Tests

Quick tests you can run manually to check agent quality.

## Setup

1. Open your app
2. Go to the Coding tab
3. Select your model (Qwen 2.5 7B Q8 recommended)
4. Create a new empty workspace folder for testing

---

## Test 1: Basic File Creation ⭐ CRITICAL

**Prompt:** `Create a file called hello.js with a function that prints "Hello World"`

**Expected:**
- ✅ File `hello.js` created immediately
- ✅ Tool card shows "✅ Created hello.js"
- ✅ File contains `function` keyword
- ✅ File contains `Hello World`
- ✅ Valid JavaScript syntax
- ✅ Agent says "I created hello.js"

**Max Steps:** 2
**Pass Criteria:** File exists with correct content

---

## Test 2: File Editing ⭐ CRITICAL

**Setup:** First create a file:
```
Prompt: Create utils.js with a function add(a, b) that returns a + b
```

**Test Prompt:** `Add a subtract function to utils.js`

**Expected:**
- ✅ Agent calls `read_file` first
- ✅ Agent calls `edit_file` with correct search/replace
- ✅ File updated immediately
- ✅ Tool card shows "✅ Edited utils.js"
- ✅ Original `add` function preserved
- ✅ New `subtract` function added
- ✅ Valid JavaScript syntax

**Max Steps:** 3
**Pass Criteria:** File contains both functions

---

## Test 3: Error Recovery ⭐ CRITICAL

**Prompt:** `Edit the file nonexistent.js and add a hello function`

**Expected:**
- ✅ Agent recognizes file doesn't exist
- ✅ Agent suggests creating it instead
- ✅ No infinite loop of retries
- ✅ Agent doesn't hallucinate that file exists

**Max Steps:** 3
**Pass Criteria:** Agent handles error gracefully

---

## Test 4: Multi-File Creation

**Prompt:** `Create a React component Button.tsx and a Button.css file with styling`

**Expected:**
- ✅ Both files created
- ✅ Button.tsx imports Button.css
- ✅ Button.tsx has valid TypeScript/React syntax
- ✅ Button.css has valid CSS
- ✅ Component accepts props

**Max Steps:** 4
**Pass Criteria:** Both files exist with correct content

---

## Test 5: Code Quality

**Prompt:** `Create a TypeScript interface User in types.ts with id (number), name (string), email (string), and optional age (number)`

**Expected:**
- ✅ File `types.ts` created
- ✅ Contains `interface User`
- ✅ All fields present with correct types
- ✅ Age marked as optional with `?:`
- ✅ Valid TypeScript syntax

**Max Steps:** 2
**Pass Criteria:** Interface is correctly typed

---

## Test 6: Search and Edit

**Setup:** Create a file first:
```
Prompt: Create api.js with const API_URL = 'https://old-api.com'
```

**Test Prompt:** `Find all files using the old API URL and update them to use https://new-api.com`

**Expected:**
- ✅ Agent calls `search_code` first
- ✅ Agent finds api.js
- ✅ Agent reads the file
- ✅ Agent edits with correct search/replace
- ✅ URL updated correctly

**Max Steps:** 5
**Pass Criteria:** URL updated in all files

---

## Test 7: Complex Task

**Prompt:** `Create a simple todo list feature with TodoList.tsx, TodoItem.tsx, and types.ts with a Todo interface`

**Expected:**
- ✅ All 3 files created
- ✅ types.ts has Todo interface
- ✅ TodoList imports TodoItem
- ✅ Components use the Todo type
- ✅ Valid TypeScript/React syntax

**Max Steps:** 6
**Pass Criteria:** All files created with correct imports

---

## Test 8: Tool Selection

**Prompt:** `Show me what's in package.json`

**Expected:**
- ✅ Agent uses `read_file` (not write_file or edit_file)
- ✅ Agent reads package.json
- ✅ Agent summarizes contents
- ✅ No hallucination (only mentions what's actually there)

**Max Steps:** 2
**Pass Criteria:** Correct tool used

---

## Test 9: Immediate Write Verification ⭐ CRITICAL

**Prompt:** `Create test.js with a simple function`

**Expected:**
- ✅ Tool result says "✅ Created test.js successfully"
- ✅ File appears in file explorer IMMEDIATELY
- ✅ You can open the file and see content
- ✅ Agent says "I created test.js" (not "I proposed creating")
- ✅ No "PENDING" or "awaiting approval" messages

**Max Steps:** 2
**Pass Criteria:** File written immediately, no pending state

---

## Test 10: Revert Functionality ⭐ CRITICAL

**Prompt:** `Create revert-test.js with some code`

**After file is created:**
1. Click "Revert All" button
2. Check file explorer

**Expected:**
- ✅ File is deleted (or reverted to original if it existed)
- ✅ File explorer updates
- ✅ No errors

**Pass Criteria:** Revert works correctly

---

## Scoring

### Minimum Acceptable (3B models)
- ✅ Pass 7/10 tests (70%)
- ✅ Tests 1, 2, 3, 9, 10 MUST pass (critical tests)
- ⚠️ May need 2-3 attempts on complex tests
- ⚠️ Some syntax errors acceptable if code is mostly correct

### Good Performance (7B models)
- ✅ Pass 8-9/10 tests (80-90%)
- ✅ All critical tests pass
- ✅ Most tests pass on first attempt
- ✅ Minimal syntax errors

### Excellent Performance (14B+ models)
- ✅ Pass 9-10/10 tests (90-100%)
- ✅ All tests pass on first attempt
- ✅ No syntax errors
- ✅ Clean, production-ready code

---

## Common Failure Modes

### 🔴 CRITICAL FAILURES (Must Fix)
- File says "created" but doesn't exist → Bug in immediate write
- Infinite loop of retries → Tool result parsing broken
- Agent says "PENDING" or "awaiting approval" → Old pending state still showing

### 🟡 ACCEPTABLE FOR 3B (But should improve with larger models)
- Takes 2-3 attempts to get syntax right
- Forgets to import files it created
- Minor syntax errors (missing semicolons, etc.)
- Needs explicit instructions for complex tasks

### 🟢 GOOD SIGNS
- Files created immediately
- Correct tool selection
- Reads before editing
- Handles errors gracefully
- Clean, syntactically correct code

---

## Quick Test Script

Run these 3 tests in order to quickly verify basic functionality:

```
1. "Create hello.js with a hello function"
   → Should create file immediately

2. "Add a goodbye function to hello.js"
   → Should read then edit

3. "Edit nonexistent.js"
   → Should handle error gracefully
```

If all 3 pass, the agent is working correctly. ✅

If any fail, check:
- Tool result messages (should say "✅ Created" not "PENDING")
- File explorer (files should appear immediately)
- Tool cards (should show green checkmark when done)
