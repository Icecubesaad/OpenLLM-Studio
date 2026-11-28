# Continue.dev Config for OpenLLM Studio

## Installation

Copy both files to your Continue.dev config directory:

```powershell
# Windows
Copy-Item config.yaml "$env:USERPROFILE\.continue\config.yaml"
Copy-Item rules.md "$env:USERPROFILE\.continue\rules.md"
```

```bash
# macOS / Linux
cp config.yaml ~/.continue/config.yaml
cp rules.md ~/.continue/rules.md
```

Then reload Continue.dev: open the command palette → "Continue: Reload Config".

---

## SECTION 3: System Message

The system message is embedded in `config.yaml` under the model's `systemMessage` field.
It enforces: planning, one-tool-per-turn, self-critique, loop guard, minimal edits,
read-before-write, test awareness, no hallucination, and final answer format.

---

## SECTION 4: Additional Recommendations

### Model settings for local llama.cpp models

| Setting | Value | Why |
|---|---|---|
| `temperature` | 0.2 | Reduces hallucinations and random drift |
| `top_p` | 0.9 | Keeps outputs focused |
| `repeat_penalty` | 1.1 | Prevents the model looping on the same tokens |
| `max_tokens` | 8192 | Enough for large edits without OOM |
| `contextLength` | 32768 | Match your model's actual ctx window |

### Context window tips

- If your model has a 4K context, set `contextLength: 4096` and `maxPromptTokens: 2048`
- If using Gemma 4B or similar small models, reduce `nRetrieve` to 10 and `nFinal` to 3
- For 7B+ models with 8K+ context, the defaults in config.yaml work well

### Preventing stuck/infinite agent loops

The three most effective settings:
1. `repeat_penalty: 1.1` in `extra_body` — stops token-level loops
2. `stop` tokens — ensures the model knows when to stop generating
3. The loop guard rule in `rules.md` — catches semantic loops at the agent level

### Autocomplete tuning

- Set `debounceDelay: 400` to avoid triggering on every keystroke
- `max_tokens: 256` keeps completions fast on local hardware
- `temperature: 0.1` makes completions predictable

### Context providers to use most

- `@codebase` — best for "find where X is used" questions
- `@diff` — always include when asking about recent changes
- `@problems` — include when asking to fix errors
- `@file` — most precise, use when you know exactly which file

### Slash commands workflow

- `/edit` — highlight code, describe change, press enter
- `/fix` — highlight error, run fix
- `/tests` — highlight function, generate tests
- `/review` — highlight PR diff or file, get review

### If the model gets stuck mid-generation

1. Press Escape to cancel
2. Reduce `contextLength` — the model may be running out of KV cache
3. Try a shorter, more specific prompt
4. Use `/edit` mode instead of chat for file changes — it's more reliable

### Recommended model sizes for agent mode

| Use case | Min VRAM | Recommended |
|---|---|---|
| Autocomplete only | 2GB | Gemma 2B Q4 |
| Chat + Edit | 4GB | Llama 3.2 3B Q4 |
| Full agent mode | 8GB | Llama 3.1 8B Q4 |
| Best quality | 16GB | Llama 3.3 70B Q2 |
