import { useCallback, useEffect, useState } from 'react';

export interface Project {
  id: string;
  name: string;
  createdAt: string;
  count: number;
}

const STORAGE_KEY = 'dropimg.projectId';

export function loadStoredProjectId(): string {
  try {
    return localStorage.getItem(STORAGE_KEY) ?? '';
  } catch {
    return '';
  }
}

export function storeProjectId(projectId: string) {
  try {
    if (projectId) {
      localStorage.setItem(STORAGE_KEY, projectId);
    } else {
      localStorage.removeItem(STORAGE_KEY);
    }
  } catch {
    // Storage can be unavailable (private mode); the choice then lasts for this page only.
  }
}

async function readError(response: Response, fallback: string): Promise<Error> {
  const payload = (await response.json().catch(() => null)) as { error?: string } | null;
  return new Error(payload?.error || fallback);
}

export async function fetchProjects(): Promise<Project[]> {
  const response = await fetch('/api/projects', { credentials: 'include' });
  if (!response.ok) throw await readError(response, 'Could not load projects.');
  return ((await response.json()) as { projects: Project[] }).projects;
}

export async function createProject(name: string): Promise<Project> {
  const response = await fetch('/api/projects', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
    credentials: 'include',
  });
  if (!response.ok) throw await readError(response, 'Could not create the project.');
  return (await response.json()) as Project;
}

export async function renameProject(projectId: string, name: string): Promise<void> {
  const response = await fetch(`/api/projects/${projectId}`, {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ name }),
    credentials: 'include',
  });
  if (!response.ok) throw await readError(response, 'Could not rename the project.');
}

export async function deleteProject(projectId: string): Promise<void> {
  const response = await fetch(`/api/projects/${projectId}`, { method: 'DELETE', credentials: 'include' });
  if (!response.ok) throw await readError(response, 'Could not delete the project.');
}

export async function addToProject(projectId: string, imageIds: string[]): Promise<void> {
  const response = await fetch(`/api/projects/${projectId}/items`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ imageIds }),
    credentials: 'include',
  });
  if (!response.ok) throw await readError(response, 'Could not add the upload to the project.');
}

/** The signed-in account's projects. Pass enabled=false (signed out) to skip the request. */
export function useProjects(enabled: boolean) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [version, setVersion] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    let isCancelled = false;

    void (async () => {
      try {
        const next = await fetchProjects();
        if (!isCancelled) setProjects(next);
      } catch (error) {
        console.error('Error loading projects:', error);
        if (!isCancelled) setProjects([]);
      } finally {
        if (!isCancelled) setLoaded(true);
      }
    })();

    return () => {
      isCancelled = true;
    };
  }, [enabled, version]);

  const reload = useCallback(async () => {
    setVersion((current) => current + 1);
  }, []);

  return { projects, loaded, reload };
}
