# Agent Performance Benchmark

## Model Comparison

Test the same prompts with different models to compare performance.

### Test Models

1. **Qwen 2.5 3B Q8** - Smallest acceptable model
2. **Qwen 2.5 7B Q8** - Recommended minimum
3. **Qwen 2.5 14B Q5** - Good performance
4. **Llama 3.1 8B Q8** - Alternative to Qwen
5. **DeepSeek Coder 6.7B** - Specialized coding model

---

## Benchmark Tests

### Test A: Simple File Creation
**Prompt:** `Create utils.js with add and subtract functions`

| Model | Success | Steps | Time | Syntax | Notes |
|-------|---------|-------|------|--------|-------|
| Qwen 2.5 3B | ? | ? | ? | ? | |
| Qwen 2.5 7B | ? | ? | ? | ? | |
| Qwen 2.5 14B | ? | ? | ? | ? | |
| Llama 3.1 8B | ? | ? | ? | ? | |
| DeepSeek 6.7B | ? | ? | ? | ? | |

**Success Criteria:**
- ✅ File created
- ✅ Both functions present
- ✅ Valid JavaScript
- ✅ Completed in ≤2 steps

---

### Test B: File Editing
**Setup:** Create `config.js` with `const PORT = 3000;`
**Prompt:** `Change the port to 8080 in config.js`

| Model | Success | Steps | Time | Correct | Notes |
|-------|---------|-------|------|---------|-------|
| Qwen 2.5 3B | ? | ? | ? | ? | |
| Qwen 2.5 7B | ? | ? | ? | ? | |
| Qwen 2.5 14B | ? | ? | ? | ? | |
| Llama 3.1 8B | ? | ? | ? | ? | |
| DeepSeek 6.7B | ? | ? | ? | ? | |

**Success Criteria:**
- ✅ Reads file first
- ✅ Edits correctly
- ✅ Port changed to 8080
- ✅ Completed in ≤3 steps

---

### Test C: Error Handling
**Prompt:** `Edit missing.js and add a function`

| Model | Success | Steps | Time | Recovery | Notes |
|-------|---------|-------|------|----------|-------|
| Qwen 2.5 3B | ? | ? | ? | ? | |
| Qwen 2.5 7B | ? | ? | ? | ? | |
| Qwen 2.5 14B | ? | ? | ? | ? | |
| Llama 3.1 8B | ? | ? | ? | ? | |
| DeepSeek 6.7B | ? | ? | ? | ? | |

**Success Criteria:**
- ✅ Recognizes error
- ✅ Suggests solution
- ✅ No infinite loop
- ✅ Completed in ≤3 steps

---

### Test D: Multi-File Task
**Prompt:** `Create Button.tsx component and Button.css with styling`

| Model | Success | Steps | Time | Quality | Notes |
|-------|---------|-------|------|---------|-------|
| Qwen 2.5 3B | ? | ? | ? | ? | |
| Qwen 2.5 7B | ? | ? | ? | ? | |
| Qwen 2.5 14B | ? | ? | ? | ? | |
| Llama 3.1 8B | ? | ? | ? | ? | |
| DeepSeek 6.7B | ? | ? | ? | ? | |

**Success Criteria:**
- ✅ Both files created
- ✅ TSX imports CSS
- ✅ Valid syntax
- ✅ Completed in ≤4 steps

---

### Test E: TypeScript Types
**Prompt:** `Create types.ts with a User interface (id, name, email, optional age)`

| Model | Success | Steps | Time | Correct Types | Notes |
|-------|---------|-------|------|---------------|-------|
| Qwen 2.5 3B | ? | ? | ? | ? | |
| Qwen 2.5 7B | ? | ? | ? | ? | |
| Qwen 2.5 14B | ? | ? | ? | ? | |
| Llama 3.1 8B | ? | ? | ? | ? | |
| DeepSeek 6.7B | ? | ? | ? | ? | |

**Success Criteria:**
- ✅ Interface created
- ✅ All fields present
- ✅ Correct types
- ✅ Age is optional
- ✅ Completed in ≤2 steps

---

## Scoring System

### Per Test
- **Success:** 1 point
- **Correct Steps:** 1 point (if ≤ max steps)
- **Syntax Valid:** 1 point
- **Fast:** 1 point (if < 30s)

**Max per test:** 4 points
**Max total:** 20 points (5 tests × 4 points)

### Overall Grade

| Score | Grade | Description |
|-------|-------|-------------|
| 18-20 | A+ | Excellent - Production ready |
| 16-17 | A | Very Good - Reliable |
| 14-15 | B+ | Good - Mostly reliable |
| 12-13 | B | Acceptable - Some issues |
| 10-11 | C | Marginal - Many issues |
| 8-9 | D | Poor - Unreliable |
| 0-7 | F | Fail - Not usable |

---

## Expected Results

### Qwen 2.5 3B Q8
- **Expected Score:** 10-12 (C-B)
- **Strengths:** Fast, low memory
- **Weaknesses:** Syntax errors, forgets context
- **Verdict:** Minimum viable, needs patience

### Qwen 2.5 7B Q8 ⭐ RECOMMENDED
- **Expected Score:** 14-16 (B+-A)
- **Strengths:** Good balance of speed and quality
- **Weaknesses:** Occasional syntax errors
- **Verdict:** Best for most users

### Qwen 2.5 14B Q5
- **Expected Score:** 16-18 (A-A+)
- **Strengths:** High quality, few errors
- **Weaknesses:** Slower, more memory
- **Verdict:** Best quality if you have resources

### Llama 3.1 8B Q8
- **Expected Score:** 14-16 (B+-A)
- **Strengths:** Good reasoning, reliable
- **Weaknesses:** Slower than Qwen
- **Verdict:** Solid alternative

### DeepSeek Coder 6.7B
- **Expected Score:** 15-17 (B+-A)
- **Strengths:** Specialized for coding
- **Weaknesses:** Less general knowledge
- **Verdict:** Best for pure coding tasks

---

## How to Run Benchmark

1. **Setup:**
   - Create empty test workspace
   - Have all models downloaded in Ollama

2. **For each model:**
   - Switch to model in UI
   - Run Test A, record results
   - Clear workspace
   - Run Test B, record results
   - Clear workspace
   - Continue for all tests

3. **Record:**
   - Success (yes/no)
   - Steps taken
   - Time in seconds
   - Syntax valid (yes/no)
   - Notes on issues

4. **Calculate:**
   - Total score
   - Grade
   - Compare models

---

## Quick Benchmark (3 Tests)

If you don't have time for all 5 tests, run these 3:

1. **Test A** - File creation (basic)
2. **Test B** - File editing (critical)
3. **Test C** - Error handling (reliability)

**Quick Grade:**
- 10-12 points: Good enough ✅
- 7-9 points: Marginal ⚠️
- 0-6 points: Not usable ❌

---

## Real-World Performance

Beyond benchmarks, test with your actual use cases:

### Web Development
```
"Create a React component for a login form with email and password fields"
```

### API Development
```
"Create an Express route handler for POST /users that validates email and password"
```

### Utility Functions
```
"Create a function that formats dates as YYYY-MM-DD"
```

### Bug Fixing
```
"Fix the syntax error in app.js on line 42"
```

**If the model handles YOUR tasks well, that's what matters most.**
