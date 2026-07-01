# Agent Performance Tests

Comprehensive test suite to measure coding agent quality across different models.

## 🚀 Quick Start

**New to testing?** Start here:

1. **[QUICK-TEST.md](./QUICK-TEST.md)** - 5-minute sanity check (5 tests)
2. **[manual-test.md](./manual-test.md)** - 30-minute comprehensive test (10 tests)
3. **[benchmark.md](./benchmark.md)** - 1-hour model comparison (5 models)

**Read this first:** [TESTING-GUIDE.md](./TESTING-GUIDE.md) - Complete testing guide

---

## 📁 Files

- **QUICK-TEST.md** - Fast verification (START HERE ⭐)
- **manual-test.md** - Detailed manual tests
- **benchmark.md** - Model comparison framework
- **test-cases.json** - Automated test definitions
- **test-runner.ts** - Automated test runner (TODO)
- **TESTING-GUIDE.md** - Complete guide
- **README.md** - This file

---

## 🎯 Test Categories

### 1. Basic Operations (10 tests)
- File creation
- File editing
- File reading
- Directory listing
- Code search

### 2. Multi-Step Tasks (5 tests)
- Multiple file creation
- Refactoring
- Component creation
- Test file generation

### 3. Error Recovery (3 tests)
- Missing file handling
- Search string mismatch
- File already exists

### 4. Code Quality (3 tests)
- TypeScript types
- Error handling
- Documentation

### 5. Tool Usage (3 tests)
- Correct tool selection
- Tool sequencing
- Argument correctness

**Total: 24 automated tests**

---

## ✅ Success Criteria

### Minimum Acceptable (3B models)
- ✅ 70%+ success rate on basic tasks
- ✅ Correct tool selection 80%+ of the time
- ✅ Valid JSON tool calls 85%+ of the time
- ✅ Files created with correct syntax 75%+ of the time
- ⚠️ May need 2-3 attempts for complex tasks

### Good Performance (7B-14B models)
- ✅ 85%+ success rate on basic tasks
- ✅ 90%+ correct tool selection
- ✅ 95%+ valid JSON tool calls
- ✅ 90%+ syntactically correct code
- ✅ Completes complex tasks in 1-2 attempts

### Excellent Performance (70B+ models)
- ✅ 95%+ success rate on all tasks
- ✅ 98%+ correct tool selection
- ✅ 99%+ valid JSON tool calls
- ✅ 95%+ production-ready code
- ✅ Completes complex tasks in 1 attempt

---

## 🧪 Running Tests

### Manual Tests (Recommended)

```bash
# 1. Quick test (5 minutes)
open QUICK-TEST.md

# 2. Full manual test (30 minutes)
open manual-test.md

# 3. Benchmark (1 hour)
open benchmark.md
```

### Automated Tests (TODO)

```bash
# Run all tests
npm run test:agent

# Run specific test suite
npm run test:agent -- basic
npm run test:agent -- multi-step
npm run test:agent -- error-recovery

# Test with specific model
npm run test:agent -- --model qwen2.5:3b
npm run test:agent -- --model qwen2.5:7b
npm run test:agent -- --model llama3.1:8b
```

---

## 📊 Expected Results

### Qwen 2.5 3B Q8
- **Score:** 10-12/20 (C-B)
- **Success Rate:** 70%
- **Use Case:** Minimum viable, quick prototyping

### Qwen 2.5 7B Q8 ⭐ RECOMMENDED
- **Score:** 14-16/20 (B+-A)
- **Success Rate:** 80-90%
- **Use Case:** Daily coding, most tasks

### Qwen 2.5 14B Q5
- **Score:** 16-18/20 (A-A+)
- **Success Rate:** 90%+
- **Use Case:** Production code, complex tasks

### Llama 3.1 8B Q8
- **Score:** 14-16/20 (B+-A)
- **Success Rate:** 80-90%
- **Use Case:** Solid alternative to Qwen

### DeepSeek Coder 6.7B
- **Score:** 15-17/20 (B+-A)
- **Success Rate:** 85-90%
- **Use Case:** Specialized coding tasks

---

## 🎯 Critical Tests (MUST PASS)

These 5 tests verify core functionality:

1. **File Creation** - Files written immediately
2. **File Editing** - Read then edit correctly
3. **Error Handling** - No infinite loops
4. **Immediate Write** - No pending state
5. **Revert** - Can undo changes

**If any fail, the agent is broken.** ❌

---

## 📈 Test Results Format

```json
{
  "model": "qwen2.5:7b",
  "timestamp": "2026-05-02T10:30:00Z",
  "results": {
    "basic_operations": {
      "total": 10,
      "passed": 9,
      "failed": 1,
      "success_rate": 0.90
    },
    "multi_step": {
      "total": 5,
      "passed": 4,
      "failed": 1,
      "success_rate": 0.80
    },
    "error_recovery": {
      "total": 3,
      "passed": 2,
      "failed": 1,
      "success_rate": 0.67
    }
  },
  "overall_score": 0.85,
  "grade": "Good"
}
```

---

## 🔧 Troubleshooting

### Low Success Rate
- Try larger model (7B instead of 3B)
- Use higher quantization (Q8 instead of Q4)
- Check system prompt
- Verify tool executor changes

### Specific Failures
- **File Creation Fails** → Check `writeFile()` in toolExecutor.ts
- **File Editing Fails** → Check `editFile()` search/replace logic
- **Error Handling Fails** → Check error messages and max steps
- **Revert Fails** → Check `rejectEdit()` implementation

---

## 📚 Documentation

- **[TESTING-GUIDE.md](./TESTING-GUIDE.md)** - Complete testing guide
- **[QUICK-TEST.md](./QUICK-TEST.md)** - 5-minute quick test
- **[manual-test.md](./manual-test.md)** - Comprehensive manual tests
- **[benchmark.md](./benchmark.md)** - Model comparison
- **[test-cases.json](./test-cases.json)** - Test definitions

---

## 🎉 Success Criteria

Your agent is ready for production if:

- ✅ Passes 4/5 quick tests
- ✅ Passes 8/10 manual tests
- ✅ All critical tests pass
- ✅ No infinite loops
- ✅ Files written immediately
- ✅ Revert works correctly

**Start with QUICK-TEST.md to verify basic functionality!** 🚀
