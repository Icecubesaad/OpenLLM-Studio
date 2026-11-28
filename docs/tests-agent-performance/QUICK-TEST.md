# ⚡ Quick Agent Test (5 Minutes)

Run these 5 tests to verify your agent works correctly with Qwen 2.5 7B Q8.

---

## ✅ Test 1: File Creation (30 seconds)

**Prompt:** `Create hello.js with a function that prints Hello World`

**Check:**
- [ ] File appears in file explorer immediately
- [ ] Tool card shows "✅ Created hello.js successfully"
- [ ] File contains `function` keyword
- [ ] Agent says "I created hello.js" (not "I proposed")
- [ ] No "PENDING" or "awaiting approval" messages

**If this fails, immediate write mode is broken.** ❌

---

## ✅ Test 2: File Editing (45 seconds)

**Step 1:** `Create utils.js with function add(a, b) { return a + b; }`

**Step 2:** `Add a subtract function to utils.js`

**Check:**
- [ ] Agent calls `read_file` first
- [ ] Agent calls `edit_file` second
- [ ] Tool card shows "✅ Edited utils.js successfully"
- [ ] File contains BOTH add and subtract functions
- [ ] Original add function is preserved

**If this fails, edit functionality is broken.** ❌

---

## ✅ Test 3: Error Handling (30 seconds)

**Prompt:** `Edit the file doesnotexist.js`

**Check:**
- [ ] Agent recognizes file doesn't exist
- [ ] Agent says something like "file not found" or "doesn't exist"
- [ ] Agent suggests creating it or asks for clarification
- [ ] NO infinite loop of retries
- [ ] Stops after 2-3 attempts max

**If this fails, error recovery is broken.** ❌

---

## ✅ Test 4: Revert Functionality (30 seconds)

**Step 1:** `Create test.js with some code`

**Step 2:** Click "Revert All" button

**Check:**
- [ ] File is deleted from file explorer
- [ ] No errors in console
- [ ] Revert button worked

**If this fails, revert functionality is broken.** ❌

---

## ✅ Test 5: Tool Selection (30 seconds)

**Prompt:** `Show me what's in package.json`

**Check:**
- [ ] Agent uses `read_file` tool
- [ ] Agent does NOT use `write_file` or `edit_file`
- [ ] Agent shows actual package.json contents
- [ ] No hallucination (only mentions what's really there)

**If this fails, tool selection is broken.** ❌

---

## 📊 Results

### All 5 Pass ✅
**Your agent is working correctly!** 

You can now:
- Use it for real coding tasks
- Run the full benchmark tests
- Test with more complex prompts

### 4 Pass, 1 Fail ⚠️
**Mostly working, but has issues.**

- If Test 1 failed → Fix immediate write mode
- If Test 2 failed → Fix edit functionality  
- If Test 3 failed → Fix error handling
- If Test 4 failed → Fix revert functionality
- If Test 5 failed → Fix tool selection

### 3 or Fewer Pass ❌
**Agent is broken. Check:**

1. Model is loaded correctly (Qwen 2.5 7B Q8)
2. Tool executor changes were applied
3. System prompt was updated
4. No errors in console
5. Workspace path is valid

---

## 🎯 Expected Behavior

### What SHOULD Happen

```
User: "Create hello.js with a hello function"

Agent thinks: [Analyzing request...]
Agent calls: write_file
Tool result: "✅ Created hello.js successfully."
Agent says: "I created hello.js with a hello function."

File appears in explorer immediately ✅
User can open and see the file ✅
No pending state ✅
```

### What SHOULD NOT Happen

```
❌ Agent says: "I proposed creating hello.js"
❌ Tool result: "⚠️ PENDING APPROVAL"
❌ File doesn't appear in explorer
❌ Agent says file is created but it's not there
❌ Infinite loop of retries
```

---

## 🔧 Troubleshooting

### File says "created" but doesn't exist
→ Check `toolExecutor.ts` - `writeFile()` should call `writeWorkspaceFile()` immediately

### Agent says "PENDING" or "awaiting approval"
→ Check system prompt - should say "Files are written IMMEDIATELY"

### Infinite loop of retries
→ Check tool result parsing - should detect "✅ Created" as success

### Revert doesn't work
→ Check `rejectEdit()` - should write original content back

### Wrong tool selected
→ Model is too small or system prompt is unclear

---

## 📝 Quick Test Log

Fill this out as you test:

```
Date: _____________
Model: Qwen 2.5 7B Q8

Test 1 (File Creation):     [ ] Pass  [ ] Fail
Test 2 (File Editing):       [ ] Pass  [ ] Fail
Test 3 (Error Handling):     [ ] Pass  [ ] Fail
Test 4 (Revert):             [ ] Pass  [ ] Fail
Test 5 (Tool Selection):     [ ] Pass  [ ] Fail

Total: ___/5

Notes:
_________________________________________________
_________________________________________________
_________________________________________________
```

---

## ⏭️ Next Steps

### If All Tests Pass ✅

1. Run the full manual test suite (10 tests)
2. Run the benchmark with different models
3. Test with your real use cases
4. Celebrate! 🎉

### If Tests Fail ❌

1. Check the specific failure mode
2. Review the code changes
3. Check console for errors
4. Re-run the failing test
5. Ask for help if stuck

---

## 💡 Pro Tips

- **Test in a clean workspace** - Don't test in your actual project
- **One test at a time** - Don't rush through all 5
- **Read tool results** - They tell you what actually happened
- **Check file explorer** - Visual confirmation files exist
- **Use "Revert All" between tests** - Start fresh each time

---

## 🎯 Success Criteria

**Minimum for 3B models:** 3/5 tests pass (Tests 1, 2, 3 must pass)
**Good for 7B models:** 4/5 tests pass
**Excellent for 14B+ models:** 5/5 tests pass

**Your target with Qwen 2.5 7B Q8: 4-5/5 tests pass** ✅
