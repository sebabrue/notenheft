import type { AuthMe, Folder, FolderColor, Snippet, SystemConfig, User } from '../types/music';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, { credentials: 'same-origin', ...init });
  if (!res.ok) {
    let msg = `Fehler ${res.status}`;
    try {
      const data = await res.json();
      msg = data.detail || JSON.stringify(data);
    } catch {
      msg = await res.text();
    }
    throw new Error(msg);
  }
  if (res.status === 204) return undefined as T;
  return res.json() as Promise<T>;
}

export const api = {
  getConfig(): Promise<SystemConfig> {
    return apiJson('/api/v1/system/config');
  },

  getMe(): Promise<AuthMe> {
    return apiJson('/api/v1/auth/me');
  },

  login(username: string, password: string): Promise<User> {
    return apiJson('/api/v1/auth/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
    });
  },

  register(username: string, password: string, registration_code: string): Promise<User> {
    return apiJson('/api/v1/auth/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password, registration_code }),
    });
  },

  logout(): Promise<void> {
    return apiJson('/api/v1/auth/logout', { method: 'POST' });
  },

  listFolders(): Promise<Folder[]> {
    return apiJson('/api/v1/folders');
  },

  createFolder(name: string, color: FolderColor = 'green'): Promise<Folder> {
    return apiJson('/api/v1/folders', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, color }),
    });
  },

  updateFolder(id: string, body: { name?: string; color?: FolderColor }): Promise<Folder> {
    return apiJson(`/api/v1/folders/${id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },

  deleteFolder(id: string): Promise<void> {
    return apiJson(`/api/v1/folders/${id}`, { method: 'DELETE' });
  },

  folderExportUrl(id: string, format: 'wav' | 'mp3'): string {
    return `/api/v1/folders/${id}/export?format=${format}`;
  },

  listSnippets(): Promise<Snippet[]> {
    return apiJson('/api/v1/snippets');
  },

  analyzeImage(
    file: File | Blob,
    mode: 'auto' | 'clap' | 'piano' = 'auto',
    folderId?: string | null
  ): Promise<Snippet> {
    const fd = new FormData();
    const fname = file instanceof File && file.name ? file.name : 'screenshot.png';
    fd.append('file', file, fname);
    fd.append('mode', mode);
    fd.append('use_ai', 'true');
    if (folderId) fd.append('folder_id', folderId);
    return apiJson('/api/v1/snippets/analyze', { method: 'POST', body: fd });
  },

  createEmpty(
    mode: 'clap' | 'piano' = 'clap',
    title = 'Neuer Takt',
    folderId?: string | null
  ): Promise<Snippet> {
    const fd = new FormData();
    fd.append('mode', mode);
    fd.append('title', title);
    if (folderId) fd.append('folder_id', folderId);
    return apiJson('/api/v1/snippets/empty', { method: 'POST', body: fd });
  },

  updateSnippet(id: string, body: Partial<Snippet>): Promise<Snippet> {
    return apiJson(`/api/v1/snippets/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
  },

  reanalyzeSnippet(id: string, mode: 'auto' | 'clap' | 'piano' = 'auto'): Promise<Snippet> {
    return apiJson(`/api/v1/snippets/${id}/reanalyze?mode=${mode}`, { method: 'POST' });
  },

  deleteSnippet(id: string): Promise<void> {
    return apiJson(`/api/v1/snippets/${id}`, { method: 'DELETE' });
  },

  exportUrl(id: string, format: 'wav' | 'mp3', renderHash?: string): string {
    const q = renderHash ? `&v=${encodeURIComponent(renderHash.slice(0, 10))}` : '';
    return `/api/v1/snippets/${id}/export?format=${format}${q}`;
  },
};
