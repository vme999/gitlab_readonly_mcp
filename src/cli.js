#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GitLabClient, GitLabError, readConfig } from './gitlab.js';
import { registerTools } from './tools.js';

try {
  const client = new GitLabClient(readConfig());
  const server = new McpServer({ name: 'gitlab_readonly_mcp', version: '0.1.3' });
  registerTools(server, client);
  await server.connect(new StdioServerTransport());
} catch (error) {
  const message = error instanceof GitLabError ? error.message : 'Could not start GitLab MCP. Check configuration.';
  console.error(message);
  process.exitCode = 1;
}
