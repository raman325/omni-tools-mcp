#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { buildServer, toolCount } from './server.js';

const server = buildServer();
await server.connect(new StdioServerTransport());
console.error(`omni-tools-mcp: ${toolCount} tools ready (stdio)`);
