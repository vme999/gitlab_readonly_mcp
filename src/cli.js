#!/usr/bin/env node
import { createRequire } from 'node:module';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { GitLabClient, GitLabError, readConfig } from './gitlab.js';
import { registerTools } from './tools.js';

const { version } = createRequire(import.meta.url)('../package.json');
let client, configError;
try {
  client = new GitLabClient(readConfig());
} catch (error) {
  if (!(error instanceof GitLabError)) throw error;
  const guidance = ' Configure GITLAB_URL and GITLAB_TOKEN (a PAT with read_api) in the MCP environment,' +
    ' then restart the server. Never share the token in chat.';
  configError = new GitLabError(error.message + guidance, 'CONFIG_ERROR');
  console.error(configError.message);
}

try {
  const server = new McpServer({ name: 'gitlab_readonly_mcp', version }, { instructions: configError?.message });
  registerTools(server, client, configError);
  await server.connect(new StdioServerTransport());
} catch (error) {
  const message = error instanceof GitLabError ? error.message : 'Could not start GitLab MCP. Check configuration.';
  console.error(message);
  process.exitCode = 1;
}
