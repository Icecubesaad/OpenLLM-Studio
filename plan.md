# UI Polish Sprint

## Goal
Fix UX issues and add message queuing for a smoother agent experience.

## User Review Required
> [!IMPORTANT] The context meter I added under the model selector is a duplicate — ContextStatusBar already renders one above the input field. Remove mine.

> [!WARNING] Message queuing changes the input behavior significantly. The input stays editable during streaming; messages queue up and send when the agent finishes.

## Proposed Changes

### [Fix] No-progress detector triggers during verification phase
The `hadEditThisStep` flag only counts file edits as "progress." But `run_command`, `start_process`, `run_tests`, and file reads are legitimate work — especially during the verification phase after all edits are done. Steps 22-26 were server startup + polling, all valid work, but the detector counted them as "no progress" and stopped the agent mid-verification.

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Widen `hadEditThisStep` to count any non-read tool call as progress (commands, processes, tests, file ops)
- Keep read_file/grep/glob/lsp as "neutral" — they don't reset the counter but don't count as progress either
- Raise threshold from 8 to 15 to accommodate verification phases

### [Fix] Remove duplicate context meter
The ContextStatusBar component already shows token usage above the input field. The bar I added under the model selector is redundant and visually cluttering.

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Remove the context meter bar under the model selector

### [Fix] Single stop button
The inline Stop button in the streaming section is too prominent. The existing stop button next to the input field should be the primary control. Remove the inline button and make the input-area stop button always visible and prominent during streaming.

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Remove the inline Stop button from the streaming indicator row
- Make the stop button next to the input field clearly styled (red, prominent) when streaming

### [New] Message Queuing
When the agent is streaming, allow the user to type and queue messages. Show queued messages as chips below the input field. When the agent finishes, auto-send the next queued message.

#### [MODIFY] src/components/CodingWindow/AgentChatPanel.tsx
- Add `queuedMessages: string[]` state
- When `isStreaming` is true and user presses Enter/Send, push to queue instead of calling `handleSend`
- Show queued messages as styled chips below the input: "Queued: 'Add dark mode...' [✕]"
- When streaming finishes (`!isStreaming` + queuedMessages.length > 0), auto-send the first queued message
- Allow clicking ✕ on chips to cancel individual queued messages

## Verification Plan
1. Run a long agent session, observe that verification steps (npm install, server start, polling) don't trigger no-progress termination
2. Verify context meter only appears once above the input field
3. Verify stop button next to input works and no duplicate stop button exists in streaming area
4. Type messages while agent is streaming, verify they appear as chips in a queue, auto-send when agent stops
5. Click ✕ on a queued chip, verify it's removed from the queue
6. Start a server with `start_process`, poll once with `read_process_output` — verify agent doesn't loop-poll and moves on after first `[running]` response

### [Fix] read_process_output polling loop
The agent called `read_process_output` 5 times in a row (steps 22-26) waiting for the server to appear as "running." The tool returns `[running]` which the model interprets as "not there yet, keep checking." The tool result should be explicit: "Server is running. Do NOT poll again."

#### [MODIFY] src/lib/coding/toolExecutor.ts
- In `readProcessOutputTool`: when the process is `[running]`, change the result from just `[running]` to `[running] — server started successfully. Do NOT call read_process_output again. Proceed with your next task.`

#### [MODIFY] src/lib/coding/tools.ts
- In `read_process_output` systemMessageDescription: add "If the result shows [running], the process started fine — do NOT poll again."
