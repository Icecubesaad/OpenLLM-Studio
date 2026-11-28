import { readWorkspaceFile, listWorkspaceFiles } from './tauri';

export interface ProjectContext {
  language: string;
  framework: string | null;
  entryPoint: string | null;
  packageManager: string | null;
  buildCommand: string | null;
  testCommand: string | null;
}

interface PackageJson {
  name?: string;
  dependencies?: Record<string, string>;
  devDependencies?: Record<string, string>;
  scripts?: Record<string, string>;
  engines?: Record<string, string>;
}

export async function detectProjectContext(workspaceRoot: string): Promise<ProjectContext> {
  const files = await listWorkspaceFiles(workspaceRoot, workspaceRoot);
  const fileNames = new Set(files.map((f) => f.name));

  // Node / JavaScript / TypeScript
  if (fileNames.has('package.json')) {
    try {
      const content = await readWorkspaceFile('package.json', workspaceRoot);
      const pkg: PackageJson = JSON.parse(content);
      const allDeps = { ...pkg.dependencies, ...pkg.devDependencies };

      const framework = detectJsFramework(allDeps);
      const hasTypescript = 'typescript' in allDeps || fileNames.has('tsconfig.json');

      return {
        language: hasTypescript ? 'TypeScript' : 'JavaScript',
        framework,
        entryPoint: detectJsEntryPoint(fileNames),
        packageManager: detectPkgManager(fileNames),
        buildCommand: pkg.scripts?.build ?? null,
        testCommand: pkg.scripts?.test ?? null,
      };
    } catch {
      // Fall through
    }
  }

  // Rust
  if (fileNames.has('Cargo.toml')) {
    return {
      language: 'Rust',
      framework: detectRustFramework(fileNames),
      entryPoint: 'src/main.rs',
      packageManager: 'cargo',
      buildCommand: 'cargo build',
      testCommand: 'cargo test',
    };
  }

  // Python
  if (fileNames.has('pyproject.toml') || fileNames.has('requirements.txt') || fileNames.has('setup.py')) {
    return {
      language: 'Python',
      framework: detectPythonFramework(fileNames),
      entryPoint: detectPythonEntryPoint(fileNames),
      packageManager: fileNames.has('pyproject.toml') ? 'pip/uv' : 'pip',
      buildCommand: null,
      testCommand: 'pytest',
    };
  }

  // Go
  if (fileNames.has('go.mod')) {
    return {
      language: 'Go',
      framework: null,
      entryPoint: 'main.go',
      packageManager: 'go',
      buildCommand: 'go build',
      testCommand: 'go test ./...',
    };
  }

  // C#
  if (files.some((f) => f.name.endsWith('.csproj'))) {
    return {
      language: 'C#',
      framework: '.NET',
      entryPoint: null,
      packageManager: 'nuget',
      buildCommand: 'dotnet build',
      testCommand: 'dotnet test',
    };
  }

  return {
    language: 'Unknown',
    framework: null,
    entryPoint: null,
    packageManager: null,
    buildCommand: null,
    testCommand: null,
  };
}

function detectJsFramework(deps: Record<string, string>): string | null {
  if ('next' in deps) return 'Next.js';
  if ('nuxt' in deps) return 'Nuxt';
  if ('svelte' in deps || '@sveltejs/kit' in deps) return 'SvelteKit';
  if ('vue' in deps) return 'Vue';
  if ('react' in deps) {
    if ('gatsby' in deps) return 'Gatsby';
    if ('remix' in deps) return 'Remix';
    if ('astro' in deps) return 'Astro';
    if ('vite' in deps || '@vitejs/plugin-react' in deps) return 'React (Vite)';
    return 'React';
  }
  if ('express' in deps) return 'Express';
  if ('fastify' in deps) return 'Fastify';
  if ('@angular/core' in deps) return 'Angular';
  return null;
}

function detectRustFramework(fileNames: Set<string>): string | null {
  if (fileNames.has('tauri.conf.json')) return 'Tauri';
  if (fileNames.has('Cargo.toml')) return null; // Could parse for actix/axum but skip for now
  return null;
}

function detectPythonFramework(fileNames: Set<string>): string | null {
  if (fileNames.has('manage.py')) return 'Django';
  if (fileNames.has('app.py') || fileNames.has('flask_config.py')) return 'Flask';
  return null;
}

function detectJsEntryPoint(fileNames: Set<string>): string | null {
  if (fileNames.has('src/main.tsx')) return 'src/main.tsx';
  if (fileNames.has('src/main.ts')) return 'src/main.ts';
  if (fileNames.has('src/index.tsx')) return 'src/index.tsx';
  if (fileNames.has('src/index.ts')) return 'src/index.ts';
  if (fileNames.has('src/main.jsx')) return 'src/main.jsx';
  if (fileNames.has('src/main.js')) return 'src/main.js';
  if (fileNames.has('src/index.jsx')) return 'src/index.jsx';
  if (fileNames.has('src/index.js')) return 'src/index.js';
  if (fileNames.has('index.ts')) return 'index.ts';
  if (fileNames.has('index.js')) return 'index.js';
  return null;
}

function detectPkgManager(fileNames: Set<string>): string | null {
  if (fileNames.has('pnpm-lock.yaml')) return 'pnpm';
  if (fileNames.has('yarn.lock')) return 'yarn';
  if (fileNames.has('bun.lockb') || fileNames.has('bun.lock')) return 'bun';
  if (fileNames.has('package-lock.json')) return 'npm';
  return 'npm';
}

function detectPythonEntryPoint(fileNames: Set<string>): string | null {
  if (fileNames.has('main.py')) return 'main.py';
  if (fileNames.has('app.py')) return 'app.py';
  if (fileNames.has('manage.py')) return 'manage.py';
  return null;
}

export function buildProjectContextPrompt(ctx: ProjectContext): string {
  const parts: string[] = [`This is a ${ctx.language} project.`];
  if (ctx.framework) parts.push(`Framework: ${ctx.framework}.`);
  if (ctx.entryPoint) parts.push(`Entry point: ${ctx.entryPoint}.`);
  if (ctx.packageManager) parts.push(`Package manager: ${ctx.packageManager}.`);
  if (ctx.buildCommand) parts.push(`Build: ${ctx.buildCommand}.`);
  if (ctx.testCommand) parts.push(`Test: ${ctx.testCommand}.`);
  return parts.join(' ');
}
