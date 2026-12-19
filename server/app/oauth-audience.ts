const mcpRequests = new WeakSet<Request>();

export const markMcpRequest = (request: Request): void => {
  mcpRequests.add(request);
};

export const audienceAccepted = (request: Request, audience: 'api' | 'mcp' | undefined): boolean =>
  audience === undefined || audience === (mcpRequests.has(request) ? 'mcp' : 'api');
