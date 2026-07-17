/**
 * Real-LLM eval task: add a reusable React Counter component.
 *
 * This file defines an `EvalTask` that a later harness will run against a
 * real LLM. The `run` function is currently a placeholder; the harness will
 * inject the agent invocation. The sanity test below verifies the workspace
 * setup works and the expectations are checkable.
 */

import { describe, it, expect } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import path from 'path';
import {
  runEvalTask,
  writeFixture,
  createTempWorkspace,
  cleanupWorkspace,
  type EvalTask,
} from '../../harness';

const packageJson = JSON.stringify(
  {
    name: 'counter-eval',
    private: true,
    version: '0.0.0',
    type: 'module',
    scripts: {
      dev: 'vite',
      build: 'tsc && vite build',
    },
    dependencies: {
      react: '^18.3.1',
      'react-dom': '^18.3.1',
    },
    devDependencies: {
      '@types/react': '^18.3.18',
      '@types/react-dom': '^18.3.5',
      '@vitejs/plugin-react': '^4.6.0',
      typescript: '~5.8.3',
      vite: '^7.0.4',
    },
  },
  null,
  2,
);

const mainTsx = `import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
`;

const appTsx = `function App() {
  return (
    <div>
      <h1>Counter Eval</h1>
      <p>Replace this with the Counter component.</p>
    </div>
  );
}

export default App;
`;

const indexHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>Counter Eval</title>
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/src/main.tsx"></script>
  </body>
</html>
`;

export const addComponentTask: EvalTask = {
  id: 'real-add-component',
  name: 'Add reusable Counter component',
  description:
    'The agent adds a reusable React Counter component and imports it into App.tsx.',
  prompt:
    'Add a reusable Counter component in src/Counter.tsx that displays a count and has increment/decrement buttons. Then import and use it in src/App.tsx.',
  setup: (workspaceRoot) => {
    writeFixture(workspaceRoot, 'package.json', packageJson);
    writeFixture(workspaceRoot, 'index.html', indexHtml);
    writeFixture(workspaceRoot, 'src/main.tsx', mainTsx);
    writeFixture(workspaceRoot, 'src/App.tsx', appTsx);
  },
  async run() {
    // Real-LLM eval: the harness will invoke the agent here.
    // This is intentionally a no-op while the task definition is being
    // validated.
  },
  expectations: [
    { type: 'file_exists', path: 'src/Counter.tsx' },
    {
      type: 'file_contains',
      path: 'src/Counter.tsx',
      content: 'useState',
    },
    {
      type: 'file_contains',
      path: 'src/Counter.tsx',
      content: 'Increment',
    },
    {
      type: 'file_contains',
      path: 'src/Counter.tsx',
      content: 'Decrement',
    },
    {
      type: 'file_contains',
      path: 'src/App.tsx',
      content: 'Counter',
    },
  ],
};

describe('real eval: add-component', () => {
  it('sets up a minimal Vite/React workspace', () => {
    const workspaceRoot = createTempWorkspace();
    try {
      addComponentTask.setup?.(workspaceRoot);

      expect(existsSync(path.join(workspaceRoot, 'package.json'))).toBe(true);
      expect(existsSync(path.join(workspaceRoot, 'index.html'))).toBe(true);
      expect(existsSync(path.join(workspaceRoot, 'src/main.tsx'))).toBe(true);
      expect(existsSync(path.join(workspaceRoot, 'src/App.tsx'))).toBe(true);

      const app = readFileSync(path.join(workspaceRoot, 'src/App.tsx'), 'utf-8');
      expect(app).toContain('Counter Eval');
    } finally {
      cleanupWorkspace(workspaceRoot);
    }
  });

  it('checks all expectations against the workspace', async () => {
    const result = await runEvalTask(addComponentTask);

    expect(result.taskId).toBe(addComponentTask.id);
    expect(result.expectationResults).toHaveLength(
      addComponentTask.expectations.length,
    );
    // The no-op run leaves the workspace in its initial state, so the
    // Counter component does not exist yet. This confirms the expectations
    // are evaluated; a later real-LLM run should make them pass.
    const counterExists = result.expectationResults.find(
      (e) =>
        e.expectation.type === 'file_exists' &&
        e.expectation.path === 'src/Counter.tsx',
    );
    expect(counterExists).toBeDefined();
    expect(counterExists!.passed).toBe(false);
  });
});
