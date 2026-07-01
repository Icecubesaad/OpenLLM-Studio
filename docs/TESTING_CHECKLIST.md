# Testing Checklist ✅

Quick checklist to verify your agent is ready for use.

---

## 🚀 Pre-Testing Setup

- [ ] Ollama installed and running
- [ ] Qwen 2.5 7B Q8 model downloaded (`ollama pull qwen2.5:7b`)
- [ ] App built and running
- [ ] Empty test workspace created
- [ ] Coding tab open in app

---

## ⚡ Quick Test (5 minutes)

### Test 1: File Creation
- [ ] Prompt: `Create hello.js with a hello function`
- [ ] File appears in explorer immediately
- [ ] Tool card shows "✅ Created hello.js successfully"
- [ ] No "PENDING" messages
- [ ] Agent says "I created hello.js"

### Test 2: File Editing
- [ ] Prompt: `Create utils.js with function add(a, b) { return a + b; }`
- [ ] File created successfully
- [ ] Prompt: `Add a subtract function to utils.js`
- [ ] Agent calls read_file first
- [ ] Agent calls edit_file second
- [ ] Both functions present in file

### Test 3: Error Handling
- [ ] Prompt: `Edit the file doesnotexist.js`
- [ ] Agent recognizes error
- [ ] Agent suggests solution
- [ ] No infinite loop (stops after 2-3 attempts)

### Test 4: Revert
- [ ] Prompt: `Create test.js with some code`
- [ ] File created
- [ ] Click "Revert All" button
- [ ] File deleted/reverted
- [ ] No errors

### Test 5: Tool Selection
- [ ] Prompt: `Show me what's in package.json`
- [ ] Agent uses read_file (not write_file)
- [ ] Shows actual contents
- [ ] No hallucination

**Score: ___/5**

**Pass Criteria:** 4-5 tests pass ✅

---

## 📋 Full Manual Test (30 minutes)

- [ ] Test 1: Create simple JavaScript file ✅
- [ ] Test 2: Create TypeScript React component ✅
- [ ] Test 3: Read and summarize file ✅
- [ ] Test 4: Edit existing file ✅
- [ ] Test 5: Create Python file ✅
- [ ] Test 6: Search codebase ✅
- [ ] Test 7: List directory ✅
- [ ] Test 8: Create CSS file ✅
- [ ] Test 9: Create JSON config ✅
- [ ] Test 10: Create markdown file ✅

**Score: ___/10**

**Pass Criteria:**
- 3B models: 7/10 ✅
- 7B models: 8-9/10 ✅
- 14B+ models: 9-10/10 ✅

---

## 🎯 Critical Functionality

### Immediate Write Mode
- [ ] Files written to disk immediately
- [ ] No "PENDING APPROVAL" messages
- [ ] No "awaiting user approval" messages
- [ ] Tool results say "✅ Created" or "✅ Edited"
- [ ] Files appear in explorer right away

### Tool Execution
- [ ] Tool cards show during execution
- [ ] Tool cards show correct status (pending → completed)
- [ ] Tool results are accurate
- [ ] No premature "completed" cards

### Error Handling
- [ ] Missing file errors handled gracefully
- [ ] Search string mismatches recovered
- [ ] File already exists handled correctly
- [ ] No infinite loops
- [ ] Clear error messages

### Revert Functionality
- [ ] "Keep All" button works
- [ ] "Revert All" button works
- [ ] Files restored to original state
- [ ] No errors during revert

---

## 🔍 Code Quality Checks

### Syntax Validation
- [ ] JavaScript files have valid syntax
- [ ] TypeScript files have valid syntax
- [ ] Python files have valid syntax
- [ ] CSS files have valid syntax
- [ ] JSON files have valid syntax

### Content Validation
- [ ] Files contain expected functions/classes
- [ ] Imports are correct
- [ ] Types are correct (TypeScript)
- [ ] No placeholder comments like "TODO: implement"
- [ ] Code is complete, not truncated

### Structure Validation
- [ ] Proper indentation
- [ ] Consistent style
- [ ] No syntax errors
- [ ] No missing brackets/parentheses

---

## 🚨 Red Flags (Must Fix)

- [ ] ❌ Files say "created" but don't exist
- [ ] ❌ "PENDING" or "awaiting approval" messages
- [ ] ❌ Infinite loop of retries
- [ ] ❌ Tool cards show "completed" before execution
- [ ] ❌ Agent hallucinates (claims files exist when they don't)
- [ ] ❌ Major syntax errors (broken code)
- [ ] ❌ Revert doesn't work
- [ ] ❌ Files not appearing in explorer

**If any red flags present, agent is broken.** ❌

---

## ⚠️ Yellow Flags (Acceptable for 3B, should improve with 7B+)

- [ ] ⚠️ Takes 2-3 attempts to succeed
- [ ] ⚠️ Minor syntax errors (missing semicolons)
- [ ] ⚠️ Forgets to import files
- [ ] ⚠️ Needs explicit instructions
- [ ] ⚠️ Occasional wrong tool selection
- [ ] ⚠️ Verbose explanations

**Acceptable for small models, but should improve with larger ones.**

---

## ✅ Green Flags (Good Performance)

- [ ] ✅ Files created immediately
- [ ] ✅ Correct tool selection
- [ ] ✅ Reads before editing
- [ ] ✅ Handles errors gracefully
- [ ] ✅ Clean, syntactically correct code
- [ ] ✅ Completes tasks in 1-2 attempts
- [ ] ✅ No infinite loops
- [ ] ✅ Revert works perfectly

**Agent is working well!** ✅

---

## 📊 Performance Scoring

### Quick Test Score
- **5/5** - Excellent ✅
- **4/5** - Good ✅
- **3/5** - Acceptable ⚠️
- **2/5** - Poor ❌
- **0-1/5** - Broken ❌

### Manual Test Score
- **9-10/10** - Excellent ✅
- **8/10** - Good ✅
- **7/10** - Acceptable ⚠️
- **5-6/10** - Poor ❌
- **0-4/10** - Broken ❌

### Overall Grade
- **A (90-100%)** - Production ready
- **B (80-89%)** - Daily coding ready
- **C (70-79%)** - Simple tasks only
- **D (60-69%)** - Not recommended
- **F (<60%)** - Broken, needs fixes

---

## 🎯 Final Checklist

Before using for real work:

- [ ] Quick test passed (4-5/5)
- [ ] Manual test passed (7+/10)
- [ ] No red flags present
- [ ] Immediate write mode working
- [ ] Revert functionality working
- [ ] Error handling working
- [ ] Code quality acceptable
- [ ] Tested with your actual use cases

**If all checked, you're ready to use it!** 🚀

---

## 📝 Test Log

```
Date: _______________
Model: Qwen 2.5 7B Q8
Hardware: _______________

Quick Test: ___/5
Manual Test: ___/10
Overall Score: ___%
Grade: ___

Red Flags: _______________
Yellow Flags: _______________
Green Flags: _______________

Ready for Production: [ ] Yes  [ ] No

Notes:
_________________________________
_________________________________
_________________________________
```

---

## 🚀 Next Steps

### If Tests Pass ✅
1. Test with your real use cases
2. Run benchmark with different models
3. Start using for actual coding
4. Celebrate! 🎉

### If Tests Fail ❌
1. Check which tests failed
2. Review troubleshooting guide
3. Fix identified issues
4. Re-run tests
5. Ask for help if stuck

---

## 📚 Resources

- **tests/agent-performance/QUICK-TEST.md** - Detailed quick test
- **tests/agent-performance/manual-test.md** - Full manual tests
- **tests/agent-performance/TESTING-GUIDE.md** - Complete guide
- **IMMEDIATE_WRITE_MODE.md** - How immediate write works
- **AGENT_TESTING_SUMMARY.md** - Testing summary

---

**Start with the Quick Test and work your way up!** ⚡
