/**
 * CodeGraph — deep code understanding for AI coding agents.
 *
 * Builds an in-memory graph of symbols (functions, classes, interfaces, types,
 * variables) and their relationships (contains, calls, imports, implements,
 * extends) for TypeScript/JavaScript repositories. The graph is rebuilt on
 * demand and can be persisted to disk for fast reloads.
 *
 * NOTE: This implementation uses the TypeScript compiler API for TS/JS files.
 * A Tree-sitter backend can be plugged in later for multi-language support.
 */

import * as ts from 'typescript';
import type { GlobMatch } from './tauri';
import { globSearch, readWorkspaceFile } from './tauri';

export type CodeGraphRelation =
  | 'contains'
  | 'calls'
  | 'importedBy'
  | 'implements'
  | 'extends'
  | 'references';

export type CodeGraphSymbolKind =
  | 'function'
  | 'class'
  | 'interface'
  | 'type'
  | 'variable'
  | 'method'
  | 'property'
  | 'enum'
  | 'module'
  | 'unknown';

export interface CodeGraphSymbol {
  /** Stable id: filePath#name@line:character */
  id: string;
  name: string;
  kind: CodeGraphSymbolKind;
  filePath: string;
  line: number;
  character: number;
}

export interface CodeGraphEdge {
  from: string;
  to: string;
  relation: CodeGraphRelation;
}

export interface CodeGraphBuildResult {
  workspaceRoot: string;
  symbols: CodeGraphSymbol[];
  edges: CodeGraphEdge[];
  generatedAt: string;
  fileCount: number;
}

export interface CodeGraphDeps {
  globSearch: (workspaceRoot: string, pattern: string, limit?: number) => Promise<GlobMatch[]>;
  readWorkspaceFile: (filePath: string, workspaceRoot: string) => Promise<string>;
}

const DEFAULT_MAX_FILES = 200;

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  'out',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.openllm',
]);

const SOURCE_EXTENSIONS = new Set(['.ts', '.tsx', '.js', '.jsx']);

function isSourceFile(path: string): boolean {
  const lower = path.toLowerCase();
  const extIndex = lower.lastIndexOf('.');
  if (extIndex === -1) return false;
  return SOURCE_EXTENSIONS.has(lower.slice(extIndex));
}

function shouldSkipPath(path: string): boolean {
  const parts = path.replace(/\\/g, '/').split('/');
  return parts.some((p) => SKIP_DIRS.has(p));
}

function makeSymbolId(filePath: string, name: string, line: number, character: number): string {
  return `${filePath}#${name}@${line}:${character}`;
}

function tsKindToGraphKind(kind: ts.SyntaxKind): CodeGraphSymbolKind {
  switch (kind) {
    case ts.SyntaxKind.FunctionDeclaration:
    case ts.SyntaxKind.FunctionExpression:
    case ts.SyntaxKind.ArrowFunction:
      return 'function';
    case ts.SyntaxKind.ClassDeclaration:
      return 'class';
    case ts.SyntaxKind.InterfaceDeclaration:
      return 'interface';
    case ts.SyntaxKind.TypeAliasDeclaration:
      return 'type';
    case ts.SyntaxKind.VariableDeclaration:
      return 'variable';
    case ts.SyntaxKind.MethodDeclaration:
      return 'method';
    case ts.SyntaxKind.PropertyDeclaration:
    case ts.SyntaxKind.PropertySignature:
      return 'property';
    case ts.SyntaxKind.EnumDeclaration:
      return 'enum';
    case ts.SyntaxKind.ModuleDeclaration:
      return 'module';
    default:
      return 'unknown';
  }
}

function getNodeName(node: ts.Node): string | null {
  if (
    ts.isFunctionDeclaration(node) ||
    ts.isClassDeclaration(node) ||
    ts.isInterfaceDeclaration(node) ||
    ts.isTypeAliasDeclaration(node) ||
    ts.isEnumDeclaration(node) ||
    ts.isModuleDeclaration(node) ||
    ts.isMethodDeclaration(node) ||
    ts.isPropertyDeclaration(node) ||
    ts.isPropertySignature(node) ||
    ts.isVariableDeclaration(node)
  ) {
    const nameNode = (node as { name?: ts.Node }).name;
    if (nameNode && ts.isIdentifier(nameNode)) {
      return nameNode.text;
    }
  }
  if (ts.isVariableDeclaration(node)) {
    // Destructuring or other patterns — skip for graph identity.
    return null;
  }
  return null;
}

function collectSymbols(
  filePath: string,
  sourceFile: ts.SourceFile,
): CodeGraphSymbol[] {
  const symbols: CodeGraphSymbol[] = [];

  function visit(node: ts.Node, parentSymbolId?: string) {
    const name = getNodeName(node);
    if (name) {
      const pos = sourceFile.getLineAndCharacterOfPosition(node.getStart(sourceFile));
      const symbol: CodeGraphSymbol = {
        id: makeSymbolId(filePath, name, pos.line + 1, pos.character),
        name,
        kind: tsKindToGraphKind(node.kind),
        filePath,
        line: pos.line + 1,
        character: pos.character,
      };
      symbols.push(symbol);
      parentSymbolId = symbol.id;
    }

    ts.forEachChild(node, (child) => visit(child, parentSymbolId));
  }

  visit(sourceFile);
  return symbols;
}

function collectEdges(
  filePath: string,
  sourceFile: ts.SourceFile,
  localSymbols: Map<string, CodeGraphSymbol>,
  globalSymbols: Map<string, CodeGraphSymbol[]>,
): CodeGraphEdge[] {
  const edges: CodeGraphEdge[] = [];

  function resolveSymbol(name: string): CodeGraphSymbol | undefined {
    // Prefer local symbol in the same file with the same name.
    const local = localSymbols.get(name);
    if (local) return local;
    // Fall back to first global symbol with matching name.
    const globals = globalSymbols.get(name);
    return globals?.[0];
  }

  function visit(node: ts.Node, containingSymbolId?: string) {
    // Track containing symbol for method/property edges.
    let currentContainer = containingSymbolId;
    const name = getNodeName(node);
    if (name) {
      const sym = localSymbols.get(name);
      if (sym) {
        currentContainer = sym.id;
        if (containingSymbolId && containingSymbolId !== sym.id) {
          edges.push({ from: containingSymbolId, to: sym.id, relation: 'contains' });
        }
      }
    }

    // Call expressions → 'calls' edge.
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const expr = node.expression;
      let callName: string | null = null;
      if (ts.isIdentifier(expr)) {
        callName = expr.text;
      } else if (ts.isPropertyAccessExpression(expr)) {
        callName = expr.name.text;
      }
      if (callName && currentContainer) {
        const target = resolveSymbol(callName);
        if (target) {
          edges.push({ from: currentContainer, to: target.id, relation: 'calls' });
        }
      }
    }

    // Class heritage: extends / implements.
    if (ts.isClassDeclaration(node) && node.heritageClauses) {
      const classSym = name ? localSymbols.get(name) : undefined;
      for (const clause of node.heritageClauses) {
        for (const type of clause.types) {
          const baseName = ts.isIdentifier(type.expression)
            ? type.expression.text
            : ts.isPropertyAccessExpression(type.expression)
              ? type.expression.name.text
              : null;
          if (baseName && classSym) {
            const target = resolveSymbol(baseName);
            if (target) {
              const relation: CodeGraphRelation =
                clause.token === ts.SyntaxKind.ExtendsKeyword ? 'extends' : 'implements';
              edges.push({ from: classSym.id, to: target.id, relation });
            }
          }
        }
      }
    }

    // Imports: create importedBy edge from importing file module pseudo-node
    // to imported symbol when resolvable. For now, record a simple reference
    // edge from each imported name to the first matching global symbol.
    if (ts.isImportDeclaration(node) && node.importClause) {
      const moduleName = ts.isStringLiteral(node.moduleSpecifier)
        ? node.moduleSpecifier.text
        : '';
      const bindings = node.importClause.namedBindings;
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          const importedName = element.name.text;
          const target = resolveSymbol(importedName);
          if (target) {
            edges.push({
              from: `${filePath}:import:${moduleName}`,
              to: target.id,
              relation: 'importedBy',
            });
          }
        }
      }
      if (node.importClause.name) {
        const defaultName = node.importClause.name.text;
        const target = resolveSymbol(defaultName);
        if (target) {
          edges.push({
            from: `${filePath}:import:${moduleName}`,
            to: target.id,
            relation: 'importedBy',
          });
        }
      }
    }

    ts.forEachChild(node, (child) => visit(child, currentContainer));
  }

  visit(sourceFile);
  return edges;
}

export class CodeGraph {
  private workspaceRoot: string;
  private deps: CodeGraphDeps;
  private symbolsById = new Map<string, CodeGraphSymbol>();
  private symbolsByName = new Map<string, CodeGraphSymbol[]>();
  private edges: CodeGraphEdge[] = [];
  private generatedAt: string | null = null;
  private maxFiles: number;

  constructor(workspaceRoot: string, deps: CodeGraphDeps = { globSearch, readWorkspaceFile }, options?: { maxFiles?: number }) {
    this.workspaceRoot = workspaceRoot;
    this.deps = deps;
    this.maxFiles = options?.maxFiles ?? DEFAULT_MAX_FILES;
  }

  /** Build or rebuild the code graph from source files in the workspace. */
  async build(options?: { force?: boolean }): Promise<CodeGraphBuildResult> {
    if (!options?.force && this.generatedAt) {
      return this.toResult();
    }

    this.symbolsById.clear();
    this.symbolsByName.clear();
    this.edges = [];

    const patterns = ['**/*.ts', '**/*.tsx', '**/*.js', '**/*.jsx'];
    const matchesArrays = await Promise.all(
      patterns.map((p) =>
        this.deps.globSearch(this.workspaceRoot, p, this.maxFiles).catch(() => [] as GlobMatch[])
      ),
    );

    const seen = new Set<string>();
    const fileSymbols = new Map<string, CodeGraphSymbol[]>();

    for (const matches of matchesArrays) {
      for (const match of matches) {
        if (this.symbolsById.size >= this.maxFiles * 5) break;
        if (match.is_dir) continue;
        const filePath = match.path.replace(/\\/g, '/');
        if (seen.has(filePath)) continue;
        if (!isSourceFile(filePath)) continue;
        if (shouldSkipPath(filePath)) continue;
        seen.add(filePath);

        try {
          const content = await this.deps.readWorkspaceFile(match.path, this.workspaceRoot);
          const sourceFile = ts.createSourceFile(
            filePath,
            content,
            ts.ScriptTarget.Latest,
            true,
            ts.ScriptKind.TS,
          );
          const symbols = collectSymbols(filePath, sourceFile);
          fileSymbols.set(filePath, symbols);
          for (const symbol of symbols) {
            this.symbolsById.set(symbol.id, symbol);
            const list = this.symbolsByName.get(symbol.name);
            if (list) {
              list.push(symbol);
            } else {
              this.symbolsByName.set(symbol.name, [symbol]);
            }
          }
        } catch {
          // Skip files that cannot be read/parsed.
        }
      }
      if (this.symbolsById.size >= this.maxFiles * 5) break;
    }

    // Second pass: edges need a global symbol index.
    for (const [filePath, symbols] of fileSymbols) {
      try {
        const content = await this.deps.readWorkspaceFile(filePath, this.workspaceRoot);
        const sourceFile = ts.createSourceFile(
          filePath,
          content,
          ts.ScriptTarget.Latest,
          true,
          ts.ScriptKind.TS,
        );
        const localMap = new Map<string, CodeGraphSymbol>();
        for (const sym of symbols) {
          localMap.set(sym.name, sym);
        }
        const edges = collectEdges(filePath, sourceFile, localMap, this.symbolsByName);
        this.edges.push(...edges);
      } catch {
        // Skip edge extraction on error.
      }
    }

    this.generatedAt = new Date().toISOString();
    return this.toResult();
  }

  /** Force a rebuild. */
  async rebuild(): Promise<CodeGraphBuildResult> {
    return this.build({ force: true });
  }

  private toResult(): CodeGraphBuildResult {
    return {
      workspaceRoot: this.workspaceRoot,
      symbols: Array.from(this.symbolsById.values()),
      edges: this.edges,
      generatedAt: this.generatedAt || new Date().toISOString(),
      fileCount: new Set(this.symbols.map((s) => s.filePath)).size,
    };
  }

  get symbols(): CodeGraphSymbol[] {
    return Array.from(this.symbolsById.values());
  }

  get graphEdges(): CodeGraphEdge[] {
    return this.edges;
  }

  /** Find symbols whose name matches the query (case-insensitive substring). */
  findSymbol(query: string, topK = 5): CodeGraphSymbol[] {
    const lower = query.toLowerCase();
    const scored = this.symbols
      .filter((s) => s.name.toLowerCase().includes(lower))
      .map((s) => {
        const exact = s.name.toLowerCase() === lower ? 2 : 0;
        const starts = s.name.toLowerCase().startsWith(lower) ? 1 : 0;
        return { symbol: s, score: exact + starts };
      });
    scored.sort((a, b) => b.score - a.score || a.symbol.name.localeCompare(b.symbol.name));
    return scored.slice(0, topK).map((s) => s.symbol);
  }

  /** Get the ids of all symbols that call the given symbol. */
  getCallers(symbolId: string): string[] {
    return [
      ...new Set(
        this.edges
          .filter((e) => e.to === symbolId && e.relation === 'calls')
          .map((e) => e.from),
      ),
    ];
  }

  /** Get the ids of all symbols called by the given symbol. */
  getCallees(symbolId: string): string[] {
    return [
      ...new Set(
        this.edges
          .filter((e) => e.from === symbolId && e.relation === 'calls')
          .map((e) => e.to),
      ),
    ];
  }

  /** Get ids of classes/interfaces that implement or extend the given symbol. */
  getImplementations(symbolId: string): string[] {
    return [
      ...new Set(
        this.edges
          .filter(
            (e) =>
              e.to === symbolId && (e.relation === 'implements' || e.relation === 'extends'),
          )
          .map((e) => e.from),
      ),
    ];
  }

  /** Compute blast radius: forward and backward closure up to a depth limit. */
  blastRadius(symbolIds: string[], depth = 2): { symbols: CodeGraphSymbol[]; edges: CodeGraphEdge[] } {
    const visited = new Set<string>();
    let frontier = [...symbolIds];
    let currentDepth = 0;
    const relevantEdges: CodeGraphEdge[] = [];

    while (frontier.length > 0 && currentDepth < depth) {
      const nextFrontier: string[] = [];
      for (const id of frontier) {
        if (visited.has(id)) continue;
        visited.add(id);
        for (const edge of this.edges) {
          if (edge.from === id || edge.to === id) {
            relevantEdges.push(edge);
            const other = edge.from === id ? edge.to : edge.from;
            if (!visited.has(other)) {
              nextFrontier.push(other);
            }
          }
        }
      }
      frontier = nextFrontier;
      currentDepth++;
    }

    const symbols = Array.from(visited)
      .map((id) => this.symbolsById.get(id))
      .filter((s): s is CodeGraphSymbol => !!s);

    return { symbols, edges: relevantEdges };
  }

  /** Resolve a symbol by exact id, or by name (returns the first match). */
  resolveSymbol(idOrName: string): CodeGraphSymbol | undefined {
    if (this.symbolsById.has(idOrName)) return this.symbolsById.get(idOrName);
    return this.symbolsByName.get(idOrName)?.[0];
  }
}
