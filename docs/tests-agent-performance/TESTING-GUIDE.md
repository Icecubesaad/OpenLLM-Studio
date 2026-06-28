# Agent Performance Testing Guide

Complete guide to testing your coding agent's performance.

---

## 📚 Test Documents

1. **QUICK-TEST.md** - 5-minute sanity check (START HERE)
2. **manual-test.md** - 10 comprehensive manual tests
3. **benchmark.md** - Compare different models
4. **test-cases.json** - Automated test definitions
5. **test-runner.ts** - Automated test runner (TODO)

---

## 🚀 Quick Start

### Step 1: Run Quick Test (5 minutes)

```bash
# Open QUICK-TEST.md and run the 5 tests manually
```

**Goal:** Verify basic functionality works

**Pass Criteria:** 4-5 tests pass

---

### Step 2: Run Manual Tests (30 minutes)

```bash
# Open manual-test.md and run all 10 tests
```

**Goal:** Comprehensive functionality check

**Pass Criteria:** 
- 3B models: 7/10 pass
- 7B models: 8-9/10 pass
- 14B+ models: 9-10/10 pass

---

### Step 3: Run Benchmark (1 hour)

```bash
# Open benchmark.md and test multiple models
```

**Goal:** Compare model performance

**Pass Criteria:** Find best model for your use case

---

## 🎯 What to Test

### Critical Tests (MUST PASS)

1. **File Creation** - Files written immediately
2. **File Editing** - Read then edit correctly
3. **Error Handling** - No infinite loops
4. **Immediate Write** - No pending state
5. **Revert** - Can undo changes

**If any of these fail, the agent is broken.** ❌

---

### Important Tests (SHOULD PASS)

6. **Multi-File** - Create multiple files
7. **Code Quality** - Valid syntax
8. **Tool Selection** - Correct tool for task
9. **Search and Edit** - Find then modify
10. **Complex Tasks** - Multi-step workflows

**If these fail, the agent is unreliable.** ⚠️

---

## 📊 Success Criteria by Model Size

### 3B Models (Qwen 2.5 3B, Phi-3 Mini)

**Minimum Acceptable:**
- ✅ 70% success rate (7/10 tests)
- ✅ Critical tests must pass (Tests 1-5)
- ⚠️ May need 2-3 attempts
- ⚠️ Some syntax errors OK
- ⚠️ May forget context after 5+ turns

**Use Case:** Quick prototyping, simple tasks

---

### 7B Models (Qwen 2.5 7B, Llama 3.1 8B) ⭐ RECOMMENDED

**Good Performance:**
- ✅ 80-90% success rate (8-9/10 tests)
- ✅ All critical tests pass
- ✅ Most tests pass first try
- ✅ Minimal syntax errors
- ✅ Handles 10+ turn conversations

**Use Case:** Daily coding, most tasks

---

### 14B+ Models (Qwen 2.5 14B, CodeLlama 34B)

**Excellent Performance:**
- ✅ 90-100% success rate (9-10/10 tests)
- ✅ All tests pass first try
- ✅ No syntax errors
- ✅ Production-ready code
- ✅ Handles complex multi-step tasks

**Use Case:** Production code, complex refactoring

---

## 🔍 What to Look For

### Good Signs ✅

- Files appear immediately in explorer
- Tool cards show "✅ Created" or "✅ Edited"
- Agent says "I created" not "I proposed"
- Correct tool selection (read before edit)
- Valid syntax in generated code
- Handles errors gracefully
- No infinite loops
- Clean, readable code

---

### Warning Signs ⚠️

- Takes 2-3 attempts to succeed
- Minor syntax errors (missing semicolons)
- Forgets to import files
- Needs explicit instructions
- Occasional wrong tool selection
- Verbose explanations

**Acceptable for 3B, should improve with 7B+**

---

### Critical Issues ❌

- Files say "created" but don't exist
- "PENDING" or "awaiting approval" messages
- Infinite loop of retries
- Major syntax errors (broken code)
- Hallucination (claims files exist when they don't)
- Wrong tool selection consistently
- Can't handle basic errors

**These indicate broken functionality - must fix**

---

## 🧪 Test Methodology

### Manual Testing

1. **Setup:** Clean workspace, select model
2. **Run:** Execute prompt, observe behavior
3. **Verify:** Check files, tool calls, results
4. **Record:** Note success/failure, issues
5. **Clean:** Revert or clear workspace

### Automated Testing (TODO)

```bash
npm run test:agent -- --model qwen2.5:7b
```

Runs all tests automatically and generates report.

---

## 📈 Tracking Performance

### Test Log Template

```
Date: 2026-05-02
Model: Qwen 2.5 7B Q8
Quantization: Q8
Hardware: M1 Mac, 16GB RAM

Test Results:
1. File Creation:      ✅ Pass (1 step, 5s)
2. File Editing:       ✅ Pass (2 steps, 8s)
3. Error Handling:     ✅ Pass (2 steps, 6s)
4. Multi-File:         ✅ Pass (3 steps, 15s)
5. Code Quality:       ✅ Pass (1 step, 7s)
6. Search and Edit:    ⚠️  Pass (4 steps, 20s) - needed retry
7. Complex Task:       ✅ Pass (5 steps, 35s)
8. Tool Selection:     ✅ Pass (1 step, 4s)
9. Immediate Write:    ✅ Pass (1 step, 5s)
10. Revert:            ✅ Pass (instant)

Score: 9/10 (90%)
Grade: A
Notes: Excellent performance, one retry needed on search task

Recommendation: Use for production ✅
```

---

## 🎓 Interpreting Results

### 90-100% Success Rate (A)
**Excellent** - Use for production work
- Reliable and consistent
- Minimal supervision needed
- Can handle complex tasks

### 80-89% Success Rate (B)
**Good** - Use for daily coding
- Mostly reliable
- Occasional supervision needed
- Good for most tasks

### 70-79% Success Rate (C)
**Acceptable** - Use with caution
- Needs supervision
- Good for simple tasks
- May need retries

### Below 70% (D-F)
**Poor** - Not recommended
- Unreliable
- Frequent failures
- Try larger model

---

## 🔧 Troubleshooting

### Low Success Rate

**Possible Causes:**
1. Model too small (try 7B instead of 3B)
2. Quantization too aggressive (try Q8 instead of Q4)
3. System prompt unclear
4. Tool executor bugs
5. Insufficient context

**Solutions:**
1. Use larger model
2. Use higher quantization
3. Improve system prompt
4. Fix bugs in tool executor
5. Provide more context in prompts

---

### Specific Test Failures

**File Creation Fails:**
- Check `writeFile()` in toolExecutor.ts
- Verify `writeWorkspaceFile()` is called
- Check file permissions

**File Editing Fails:**
- Check `editFile()` search/replace logic
- Verify `findSearchMatch()` works
- Check indentation handling

**Error Handling Fails:**
- Check error messages are clear
- Verify no infinite loops
- Check max steps limit

**Revert Fails:**
- Check `rejectEdit()` implementation
- Verify original content is saved
- Check file write permissions

---

## 📊 Benchmark Results Template

| Model | Size | Quant | Score | Grade | Speed | Memory | Notes |
|-------|------|-------|-------|-------|-------|--------|-------|
| Qwen 2.5 3B | 3B | Q8 | 12/20 | C | Fast | 4GB | Minimum viable |
| Qwen 2.5 7B | 7B | Q8 | 16/20 | A | Medium | 8GB | Recommended ⭐ |
| Qwen 2.5 14B | 14B | Q5 | 18/20 | A+ | Slow | 12GB | Best quality |
| Llama 3.1 8B | 8B | Q8 | 15/20 | B+ | Medium | 9GB | Good alternative |
| DeepSeek 6.7B | 6.7B | Q8 | 16/20 | A | Medium | 7GB | Best for coding |

---

## 🎯 Recommendations

### For Most Users
**Use Qwen 2.5 7B Q8**
- Best balance of speed and quality
- 80-90% success rate
- Handles most tasks well
- Reasonable memory usage (8GB)

### For Low-End Hardware
**Use Qwen 2.5 3B Q8**
- Minimum viable performance
- 70% success rate
- Fast but needs patience
- Low memory (4GB)

### For Best Quality
**Use Qwen 2.5 14B Q5 or higher**
- 90%+ success rate
- Production-ready code
- Handles complex tasks
- Requires 12GB+ RAM

### For Coding-Specific Tasks
**Use DeepSeek Coder 6.7B**
- Specialized for coding
- 80-90% success rate
- Better at code patterns
- Medium memory (7GB)

---

## 📝 Next Steps

1. ✅ Run QUICK-TEST.md (5 min)
2. ✅ Run manual-test.md (30 min)
3. ✅ Run benchmark.md (1 hour)
4. ✅ Test with your real use cases
5. ✅ Document your results
6. ✅ Choose best model for your needs

---

## 🎉 Success!

If your agent passes the tests, you have:
- ✅ Working immediate write mode
- ✅ Reliable file operations
- ✅ Good error handling
- ✅ Correct tool selection
- ✅ Quality code generation

**You're ready to use it for real coding tasks!** 🚀
