/**
 * MCP Tools definitions for NDB operations
 */

import { zodToJsonSchema } from 'zod-to-json-schema';
import { ProvisionDatabaseRequestSchema, RestoreDatabaseRequestSchema, UpdateTimeMachineRequestSchema, CreateCloneRequestSchema, CreateDbserverRequestSchema } from './schemas.js';

// Generate the full schema
const fullCreateDbserverInputSchema = zodToJsonSchema(CreateDbserverRequestSchema);
// Clone and override required fields for tool input
const createDbserverInputSchema = {
  ...fullCreateDbserverInputSchema,
  required: ['name']
};

// Generate the full schema
const fullProvisionDatabaseInputSchema = zodToJsonSchema(ProvisionDatabaseRequestSchema);
// Clone and override required fields for tool input
const provisionDatabaseInputSchema = {
  ...fullProvisionDatabaseInputSchema,
  required: ['databaseType', 'name']
};

// Generate the full schema
const fullCreateCloneInputSchema = zodToJsonSchema(CreateCloneRequestSchema);
// Clone and override required fields for tool input
const createCloneInputSchema = {
  ...fullCreateCloneInputSchema,
  required: ['timeMachineId', 'name']
};

export const tools = [
  ////////////////////////
  // Database Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Database Server Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Clone Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Time Machine Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Snapshot Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Cluster Management, Profile Management, SLA Management, Operations and Monitoring, Alerts,
  // User Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Tag Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).

  // Storage Consumption & Monitoring: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
];
