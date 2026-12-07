import { createApiClient, type ApiClientOptions } from '@taskoid/client';
import type { McpApi } from './tools.js';

export interface McpApiOptions {
  baseUrl: string;
  fetchImpl: typeof fetch;
  headers: () => Record<string, string>;
  writeAttribution?: ApiClientOptions['writeAttribution'];
}

export const createMcpApi = (options: McpApiOptions): McpApi => (extra = {}) => createApiClient({
  baseUrl: options.baseUrl,
  fetchImpl: options.fetchImpl,
  headers: () => ({ ...options.headers(), ...extra }),
  ...(options.writeAttribution === undefined ? {} : { writeAttribution: options.writeAttribution }),
});
