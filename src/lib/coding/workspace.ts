const STORAGE_KEY = 'openllm-recent-projects';
const MAX_PROJECTS = 10;

export function getRecentProjects(): string[] {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    return stored ? JSON.parse(stored) : [];
  } catch {
    return [];
  }
}

export function addRecentProject(path: string): void {
  const projects = getRecentProjects().filter((p) => p !== path);
  projects.unshift(path);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(projects.slice(0, MAX_PROJECTS)));
}

export function removeRecentProject(path: string): void {
  const projects = getRecentProjects().filter((p) => p !== path);
  localStorage.setItem(STORAGE_KEY, JSON.stringify(projects));
}
