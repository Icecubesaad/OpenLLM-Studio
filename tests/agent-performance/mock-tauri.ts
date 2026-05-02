/**
 * Mock Tauri functions for testing in Node.js environment
 */

import * as fs from 'fs';
import * as path from 'path';
import type { FileNode, SearchResult, LintIssue } from '../../src/lib/coding/types';

export async function readWorkspaceFile(
  filePath: string,
  workspaceRoot: string
): Promise<string> {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.join(workspaceRoot, filePath);
  return fs.readFileSync(fullPath, 'utf-8');
}

export async function writeWorkspaceFile(
  filePath: string,
  content: string,
  workspaceRoot: string
): Promise<void> {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.join(workspaceRoot, filePath);
  const dir = path.dirname(fullPath);
  
  // Create directory if it doesn't exist
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
  
  fs.writeFileSync(fullPath, content, 'utf-8');
}

export async function listWorkspaceFiles(
  dir: string,
  workspaceRoot: string
): Promise<FileNode[]> {
  const fullPath = path.isAbsolute(dir) ? dir : path.join(workspaceRoot, dir);
  const entries = fs.readdirSync(fullPath, { withFileTypes: true });
  
  return entries.map(entry => ({
    name: entry.name,
    type: entry.isDirectory() ? 'directory' as const : 'file' as const,
    path: path.join(fullPath, entry.name),
  }));
}

export async function searchCode(
  query: string,
  workspaceRoot: string,
  filePattern?: string
): Promise<SearchResult[]> {
  // Simple mock implementation - just search in all files
  const results: SearchResult[] = [];
  
  function searchInDir(dir: string) {
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      
      if (entry.isDirectory()) {
        searchInDir(fullPath);
      } else if (entry.isFile()) {
        try {
          const content = fs.readFileSync(fullPath, 'utf-8');
          const lines = content.split('\n');
          
          lines.forEach((line, index) => {
            if (line.includes(query)) {
              results.push({
                path: fullPath,
                line_number: index + 1,
                line_content: line,
              });
            }
          });
        } catch {
          // Skip files that can't be read
        }
      }
    }
  }
  
  searchInDir(workspaceRoot);
  return results;
}

export async function runLinter(filePath: string, workspaceRoot: string): Promise<LintIssue[]> {
  // Mock linter - always returns empty array
  return [];
}

export async function createWorkspaceDirectory(dirPath: string, workspaceRoot: string): Promise<void> {
  const fullPath = path.isAbsolute(dirPath) ? dirPath : path.join(workspaceRoot, dirPath);
  fs.mkdirSync(fullPath, { recursive: true });
}

export async function deleteWorkspacePath(filePath: string, workspaceRoot: string): Promise<void> {
  const fullPath = path.isAbsolute(filePath) ? filePath : path.join(workspaceRoot, filePath);
  fs.rmSync(fullPath, { recursive: true, force: true });
}

export async function renameWorkspacePath(oldPath: string, newPath: string, workspaceRoot: string): Promise<void> {
  const fullOldPath = path.isAbsolute(oldPath) ? oldPath : path.join(workspaceRoot, oldPath);
  const fullNewPath = path.isAbsolute(newPath) ? newPath : path.join(workspaceRoot, newPath);
  fs.renameSync(fullOldPath, fullNewPath);
}

export async function gitCheckpoint(workspaceRoot: string, message: string): Promise<void> {
  // Mock - do nothing
}

export async function gitUndoCheckpoint(workspaceRoot: string): Promise<void> {
  // Mock - do nothing
}
