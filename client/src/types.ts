export type Role = 'user' | 'assistant';

export interface ToolActivity {
  id: string;
  name: string;
  detail: string;
  status: 'running' | 'ok' | 'error';
}

export interface Review {
  status: 'streaming' | 'done' | 'error' | 'skipped';
  text: string;
  message?: string;
}

export interface ChatMessage {
  id: string;
  role: Role;
  text: string;
  tools?: ToolActivity[];
  review?: Review;
  notice?: string;
  error?: string;
  streaming?: boolean;
}

export interface StagedFile {
  path: string;
  content: string;
  previous: string | null;
}

export interface RepoInfo {
  full_name: string;
  private: boolean;
  default_branch: string;
  updated_at?: string;
  description?: string;
}

export interface TreeFile {
  path: string;
  size: number;
  sha: string;
}

export type Tab = 'chat' | 'files' | 'changes';

export interface AppConfig {
  defaultRepo: string;
  writerModel: string;
  reviewModel: string;
  writer: boolean;
  gemini: boolean;
  github: boolean;
}

export function uid(): string {
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
