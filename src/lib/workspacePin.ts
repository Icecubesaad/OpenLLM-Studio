let workspacePinQueue: Promise<void> = Promise.resolve();

/** Serialize workspace transitions, while allowing a later transition to recover from a failure. */
export function enqueueWorkspacePin(operation: () => Promise<void>): Promise<void> {
  const next = workspacePinQueue.then(operation, operation);
  workspacePinQueue = next;
  return next;
}

/**
 * Wait for the current transition. A failed transition must not poison every
 * later IPC call: callers only need to know the pin attempt has settled, and
 * the failure itself is reported through the store's `workspaceError`. The
 * queue keeps its rejected state internally so a later enqueue can still
 * recover from it via the rejection handler in `enqueueWorkspacePin`.
 */
export function waitForWorkspacePin(): Promise<void> {
  return workspacePinQueue.catch(() => {});
}
