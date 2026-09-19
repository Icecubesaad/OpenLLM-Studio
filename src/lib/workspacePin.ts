let workspacePinQueue: Promise<void> = Promise.resolve();

/** Serialize workspace transitions, while allowing a later transition to recover from a failure. */
export function enqueueWorkspacePin(operation: () => Promise<void>): Promise<void> {
  const next = workspacePinQueue.then(operation, operation);
  workspacePinQueue = next;
  return next;
}

/** Wait for the current transition. A failed transition intentionally rejects so guarded IPC cannot run against stale backend state. */
export function waitForWorkspacePin(): Promise<void> {
  return workspacePinQueue;
}
