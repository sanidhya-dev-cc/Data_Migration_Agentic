import axios from 'axios';
import {
  DatabaseConfig,
  MigrationResponse,
  SchemaAnalysis,
  ValidationResult,
  TableInfo
} from '../types';

const API_BASE_URL = process.env.REACT_APP_API_URL || 'http://localhost:8000';

const api = axios.create({
  baseURL: API_BASE_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

export const TOKEN_STORAGE_KEY = 'agentic_ops_token';

const readToken = (): string | null => {
  try {
    return localStorage.getItem(TOKEN_STORAGE_KEY);
  } catch {
    return null;
  }
};

// Attach the access token (if any) to every request.
api.interceptors.request.use((config) => {
  const token = readToken();
  if (token) {
    config.headers = config.headers || {};
    (config.headers as Record<string, string>).Authorization = `Bearer ${token}`;
  }
  return config;
});

export interface AuthUser {
  username: string;
  role: string;
}

export interface LoginResult {
  access_token: string;
  token_type: string;
  expires_in: number;
  user: AuthUser;
}

export const authApi = {
  login: async (username: string, password: string): Promise<LoginResult> => {
    const response = await api.post('/api/auth/login', { username, password });
    return response.data;
  },

  me: async (): Promise<AuthUser> => {
    const response = await api.get('/api/auth/me');
    return response.data;
  },

  logout: async () => {
    const response = await api.post('/api/auth/logout');
    return response.data;
  },
};

export const discoveryApi = {
  testConnection: async (dbConfig: DatabaseConfig) => {
    const response = await api.post('/api/discovery/test-connection', dbConfig);
    return response.data;
  },

  listDatabases: async () => {
    const response = await api.get('/api/discovery/databases');
    return response.data;
  },
};

export const schemaApi = {
  analyzeSchema: async (dbConfig: DatabaseConfig): Promise<SchemaAnalysis> => {
    const response = await api.post('/api/schema/analyze', dbConfig);
    return response.data;
  },

  getSourceSchema: async (dbId: string) => {
    const response = await api.get(`/api/schema/source/${dbId}`);
    return response.data;
  },

  getTargetSchema: async (dbId: string) => {
    const response = await api.get(`/api/schema/target/${dbId}`);
    return response.data;
  },

  compareSchemas: async (sourceConfig: DatabaseConfig, targetConfig: DatabaseConfig) => {
    const response = await api.post('/api/schema/compare', {
      source_config: sourceConfig,
      target_config: targetConfig,
    });
    return response.data;
  },
};

export const migrationApi = {
  startMigration: async (request: {
    migration_name: string;
    source_db: DatabaseConfig;
    intermediate_db?: DatabaseConfig;
    target_db: DatabaseConfig;
    tables: TableInfo[];
    migration_mode: string;
    business_priority: string;
    max_downtime_minutes: number;
    user_notes?: string;
  }): Promise<MigrationResponse> => {
    const response = await api.post('/api/migration/start', request);
    return response.data;
  },

  getMigrationStatus: async (migrationId: string): Promise<MigrationResponse> => {
    const response = await api.get(`/api/migration/${migrationId}/status`);
    return response.data;
  },

  approveMigration: async (
    migrationId: string,
    approved: boolean,
    comments?: string,
    approver?: string
  ) => {
    const response = await api.post(`/api/migration/${migrationId}/approve`, {
      migration_id: migrationId,
      approved,
      comments,
      approver: approver || 'user',
    });
    return response.data;
  },

  cancelMigration: async (migrationId: string) => {
    const response = await api.post(`/api/migration/${migrationId}/cancel`);
    return response.data;
  },
};

export const validationApi = {
  getValidationResult: async (migrationId: string): Promise<ValidationResult> => {
    const response = await api.get(`/api/validation/${migrationId}`);
    return response.data;
  },

  reconcileValidation: async (migrationId: string) => {
    const response = await api.post(`/api/validation/${migrationId}/reconcile`);
    return response.data;
  },
};

export default api;
