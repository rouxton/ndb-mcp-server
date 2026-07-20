#!/usr/bin/env node

/**
 * NDB MCP Server - Main Entry Point
 * 
 * A Model Context Protocol server for Nutanix Database Service (NDB)
 * that enables Claude Desktop and other MCP-compatible LLMs to manage
 * databases, clones, snapshots, and infrastructure through natural language.
 */

// Load environment variables from .env file
import 'dotenv/config';
// import "mcps-logger/console"; // Uncomment if you want to use console logging
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import { EngineParameter, ParameterClassification, ValidationResponse } from './types.js';
import {
  ErrorCode,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';

import { NDBClient, createNDBClient } from './ndb_client.js';
import { advancedFilter, validateAndCollectMissingParams, mapTags, mapNameValueProperties, paginate } from './utils.js';
import { tools } from './tools.js';
import { ProvisionDatabaseRequestSchema, RestoreDatabaseRequestSchema, UpdateTimeMachineRequestSchema, CreateCloneRequestSchema, CreateDbserverRequestSchema } from './schemas.js';
import { bridgeInputSchema } from './schema_bridge.js';
import type { ToolCallArgs } from './types.js';
import {
  loadCustomInstructions,
  generateSystemPrompt
} from './custom_instructions.js';

// Load custom instructions before constructing the server: the policy text below
// is passed to the SDK via the `instructions` option, negotiated during initialize.
const customInstructionsConfig = loadCustomInstructions();

const serverInstructions = `NDB MCP Server for managing Nutanix Database Service (NDB) with custom instructions support.
It provides multiple tools to manage databases, clones, snapshots, and infrastructure through natural language commands.

Custom Instructions Support:
- Supports custom behavioral instructions via environment variables

Hints:
- Most of the request asking for information about databases will go either through list_databases or list_dbservers, the latter being able to provide information about databases running on a specific dbserver, and thus also aother information like the cluster
- Use the most specific attributes first to reduce the result set.
- Combine multiple filters in the same query to narrow down the results.
- If a request or action fails, never try to fall back to a more generic tool, always get back to the user with the error message and ask him if he wants to fix the request or to retry (for instance if it was a network transient issue).
- This MCP server does not provide tools to configure NDB itself, such as creating users or configuring profiles. It is focused on database management, clones, snapshots, and infrastructure operations. Configure NDB using the official NDB UI or CLI.
- Any request involving mass action (creating or deleting several databases, servers, clones, etc.) should be avoided to prevent accidental data loss or service disruption.
- When displaying information about any entity (databases, clones, snapshots, etc.), always include the entity name for easy identification (avoid entity ID only as it might not be meaningful).
- Time values are GMT if not specified otherwise in the value. Convert to local TZ before displaying.
- Tags has to be preexisting in NDB before being assigned to any entity. Ensure tags exist before suggesting their use.

Instructions:
- Always check all the tools available and use the most efficient one, i.e. the one(s) that could retrieve the right information with the minimum effort (time and resources like tokens).
- **CRITICAL** : When an error occurs, always get back to the user and ask for instruction, never try to solve it by yourself, the problem might be caused by a recent change in the API so you won't fix it alone.
- If you need to make changes to the request, explain the changes to the user and ask for confirmation before proceeding.
- When a read-only request is ambiguous about scope (e.g. "databases on this server" could mean original databases only, clones only, or both — see list_dbservers/get_dbserver's independent loadDatabases/loadClones flags), ask the user to confirm the intended scope before querying with a default that silently narrows it. A silently incomplete answer (e.g. omitting all clones because loadClones wasn't set) is worse than one extra clarifying question.
- Follow any custom instructions listed below.
- When a password or sensitive information is required, always ask the user to provide it and generate one only if he askes for it

${generateSystemPrompt(customInstructionsConfig)}
`;

// Create the MCP server
const server = new McpServer(
  {
    name: 'ndb-mcp-server',
    version: '1.4.1', // Updated version with custom instructions support
  },
  {
    // Required since SDK 1.x: request handlers for a given capability are rejected
    // at registration time unless that capability is declared here.
    capabilities: {
      tools: {}
    },
    // Global server policy, surfaced to the client via initialize's `instructions` field
    // rather than serverInfo.description (which is implementation metadata, not agent guidance).
    instructions: serverInstructions
  }
);

// Initialize NDB client
let ndbClient: NDBClient;

try {
  ndbClient = createNDBClient();

  console.error('✅ NDB MCP Server initialized successfully');
  if (customInstructionsConfig.instructions.length > 0) {
    console.error(`📋 Loaded ${customInstructionsConfig.instructions.length} custom instructions`);
  }
} catch (error) {
  console.error('❌ Failed to initialize NDB client:', error);
  process.exit(1);
}

// Formats an unexpected failure into the CallToolResult content the server has always returned
// for it (compact JSON error payload). McpError instances are re-thrown as-is so the SDK surfaces
// them as protocol-level errors, exactly as before the McpServer migration.
function toToolError(error: unknown): { content: [{ type: 'text'; text: string }] } {
  if (error instanceof McpError) {
    throw error;
  }
  const errorMessage = error instanceof Error ? error.message : 'Unknown error occurred';
  const statusCode = (error as any).response?.status;
  const responseData = (error as any).response?.data;

  let detailedError = `NDB API Error: ${errorMessage}`;
  if (statusCode) {
    detailedError += ` (HTTP ${statusCode})`;
  }
  if (responseData) {
    detailedError += `\nResponse: ${JSON.stringify(responseData)}`;
  }
  return {
    content: [{
      type: 'text',
      text: JSON.stringify({
        status: 'error',
        message: errorMessage,
        details: detailedError,
        timestamp: new Date().toISOString()
      })
    }]
  };
}

// Wraps a successful handler result in the compact CallToolResult shape every tool has always
// returned (minimized JSON; custom instructions are advertised once in the initialize response,
// not repeated per call).
function toToolResult(result: any): { content: [{ type: 'text'; text: string }] } {
  return { content: [{ type: 'text', text: JSON.stringify(result) }] };
}

// Shared per-tool callback wrapper, replacing the single CallToolRequestSchema handler that
// existed before the McpServer migration (registerTool requires one callback per tool).
function makeToolHandler(fn: (args: any) => Promise<any>) {
  return async (args: any) => {
    try {
      return toToolResult(await fn(args));
    } catch (error) {
      return toToolError(error);
    }
  };
}

// Not-yet-migrated tools are still routed through handleToolCall's switch and registered here
// with a permissive bridge schema (see schema_bridge.ts). Each migration batch removes its tools
// from the `tools` array in tools.ts and registers them individually below instead, with a
// hand-crafted Zod schema.
for (const tool of tools) {
  server.registerTool(
    tool.name,
    {
      description: tool.description,
      inputSchema: bridgeInputSchema(tool.inputSchema),
      annotations: tool.annotations
    },
    makeToolHandler((args) => handleToolCall(tool.name, args as ToolCallArgs))
  );
}

///////////////////////////////////
// Tag Management (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_tags',
  {
    description: `Get all tags. Tags can be filtered by entity type, ID, and name.

    **Available Filters:**
    - **entityType**: Filter by entity type - DATABASE, TIME_MACHINE, CLONE, DATABASE_SERVER
    - **id**: Filter tags by tag ID
    - **name**: Filter tags by tag name

    **Returned Fields:**
    - id: Tag ID
    - name: Tag name
    - description: Tag description
    - owner: Owner of the tag
    - required: Whether the tag is required
    - status: Tag status (ENABLED or DEPRECATED)
    - entityType: Type of entity this tag applies to
    - values: Number of values assigned to this tag
    - dateCreated: Creation timestamp
    - dateModified: Last modification timestamp

    **Use Cases:**
    - List all available tags in the NDB system
    - Find tags for a specific entity type (e.g., all DATABASE tags)
    - Get tag information for assignment to entities
    - Search for specific tags by name or ID

    **Note:** Tags must be pre-existing in NDB before they can be assigned to any entity such as databases, clones, time machines, or database servers.
    `,
    inputSchema: {
      entityType: z.enum(['DATABASE', 'TIME_MACHINE', 'CLONE', 'DATABASE_SERVER']).describe('Filter tags by entity type').optional(),
      id: z.string().describe('Filter tags by tag ID').optional(),
      name: z.string().describe('Filter tags by tag name').optional()
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListTags)
);

server.registerTool(
  'create_tag',
  {
    description: `Create a new tag in NDB.

    **Key Features:**
    - Create a new tag that can be assigned to various entity types
    - Tags can be marked as required for organization purposes
    - Tags can have ENABLED or DEPRECATED status

    **Parameters:**
    - **name** (required): The name of the tag
    - **entityType** (required): Type of entity this tag applies to (DATABASE, TIME_MACHINE, CLONE, DATABASE_SERVER)
    - **description** (optional): Description for the tag
    - **required** (optional, default: false): Whether this tag is required for entities
    - **status** (optional, default: ENABLED): Tag status - ENABLED or DEPRECATED

    **Use Cases:**
    - Create tags for organizing and categorizing entities
    - Use tags for cost allocation (e.g., "CostCenter"), environment tracking (prod, dev, test), or business units
    - Create required tags to enforce consistent tagging across entities
    - Create tags before assigning them to databases, clones, time machines, or database servers

    **Note:** Tag names should be unique and descriptive. The entityType determines which entity types can use this tag.
    `,
    inputSchema: {
      name: z.string().describe('The name of the tag'),
      entityType: z.enum(['DATABASE', 'TIME_MACHINE', 'CLONE', 'DATABASE_SERVER']).describe('Type of entity this tag applies to'),
      description: z.string().describe('Description for the tag').optional(),
      required: z.boolean().describe('Whether this tag is required for entities').default(false),
      status: z.enum(['ENABLED', 'DEPRECATED']).describe('Tag status').default('ENABLED')
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleCreateTag)
);

server.registerTool(
  'update_tag',
  {
    description: `Update an existing tag in NDB.

    **Key Features:**
    - Update tag properties (name, description, owner, status)
    - Change whether a tag is required or optional
    - Enable or deprecate tags

    **Parameters:**
    - **id** (required): The ID of the tag to update
    - **name** (required): New name for the tag
    - **owner** (required): Owner ID for the tag
    - **description** (optional): New description for the tag
    - **required** (optional): Whether this tag is required for entities
    - **status** (optional): Tag status - ENABLED or DEPRECATED

    **Use Cases:**
    - Rename tags for clarity or consistency
    - Update tag descriptions to reflect current usage
    - Change tag ownership
    - Deprecate tags that are no longer in use
    - Modify tag requirements as organization policies change

    **Important:** The owner parameter is required when updating a tag and must be a valid user ID in the system.
    `,
    inputSchema: {
      id: z.string().describe('The ID of the tag to update'),
      name: z.string().describe('New name for the tag'),
      owner: z.string().describe('Owner ID for the tag'),
      description: z.string().describe('New description for the tag').optional(),
      required: z.boolean().describe('Whether this tag is required for entities').optional(),
      status: z.enum(['ENABLED', 'DEPRECATED']).describe('Tag status').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateTag)
);

server.registerTool(
  'delete_tag',
  {
    description: `Delete a tag from NDB.

    **Key Features:**
    - Remove a tag from the system
    - Tag must not be assigned to any entities before deletion

    **Parameters:**
    - **id** (required): The ID of the tag to delete

    **Use Cases:**
    - Remove tags that are no longer needed
    - Clean up obsolete tag definitions
    - Remove deprecated tags from the system

    **Important:**
    - Before deleting a tag, ensure it is not assigned to any databases, clones, time machines, or database servers
    - Verify tag assignments before attempting deletion to avoid errors
    - The operation will fail if the tag is still in use

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually delete the tag
    `,
    inputSchema: {
      id: z.string().describe('The ID of the tag to delete'),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually delete the tag.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleDeleteTag)
);

/**
 * Handle tool calls by routing to appropriate handlers
 */
async function handleToolCall(name: string, args: ToolCallArgs): Promise<any> {
  switch (name) {
    // Database Management
    case 'list_databases':
      return handleListDatabases(args);
    case 'get_database':
      return handleGetDatabase(args);
    case 'provision_database':
      return handleProvisionDatabase(args); 
    case 'register_database':
      return handleRegisterDatabase(args);
    case 'update_database':
      return handleUpdateDatabase(args);
    case 'remove_database':
      return handleRemoveDatabase(args);

    // Database Server Management
    case 'list_dbservers':
      return handleListDbservers(args);
    case 'get_dbserver':
      return handleGetDbserver(args);
    case 'create_dbserver':
      return handleCreateDbserver(args);
    case 'register_dbserver':
      return handleRegisterDbserver(args);
    case 'update_dbserver':
      return handleUpdateDbserver(args);
    case 'delete_dbserver':
      return handleDeleteDbserver(args);

    // Clone Management
    case 'list_clones':
      return handleListClones(args);
    case 'get_clone':
      return handleGetClone(args);
    case 'create_clone':
      return handleCreateClone(args);
    case 'refresh_clone':
      return handleRefreshClone(args);
    case 'delete_clone':
      return handleDeleteClone(args);

    // Time Machine Management
    case 'list_time_machines':
      return handleListTimeMachines(args);
    case 'get_time_machine':
      return handleGetTimeMachine(args);
    case 'get_time_machine_capability':
      return handleGetTimeMachineCapability(args);
    case 'pause_time_machine':
      return handlePauseTimeMachine(args);
    case 'resume_time_machine':
      return handleResumeTimeMachine(args);
    case 'add_authorized_server':
      return handleAddAuthorizedServer(args);
    case 'get_authorized_server':
      return handleGetAuthorizedServer(args);
    case 'get_time_machine_access':
      return handleGetTimeMachineAccess(args);
    case 'grant_time_machine_access':
      return handleGrantTimeMachineAccess(args);

    // Snapshot Management
    case 'list_snapshots':
      return handleListSnapshots(args);
    case 'get_snapshot':
      return handleGetSnapshot(args);
    case 'take_snapshot':
      return handleTakeSnapshot(args);
    case 'delete_snapshot':
      return handleDeleteSnapshot(args);
    case 'replicate_snapshot':
      return handleReplicateSnapshot(args);

    // Infrastructure
    case 'list_clusters':
      return handleListClusters(args);
    case 'get_cluster':
      return handleGetCluster(args);
    case 'get_cluster_by_name':
      return handleGetClusterByName(args);
    case 'list_profiles':
      return handleListProfiles(args);
    case 'get_profile':
      return handleGetProfile(args);  
    case 'list_slas':
      return handleListSlas(args);
    case 'get_sla':
      return handleGetSla(args);

    // Operations and Monitoring
    case 'list_operations':
      return handleListOperations(args);
    case 'get_operation':
      return handleGetOperation(args);
    case 'list_alerts':
      return handleListAlerts(args);
    case 'get_alert':
      return handleGetAlert(args);

    // User Management
    case 'list_users':
      return handleListUsers(args);
    case 'get_user':
      return handleGetUser(args);
    case 'list_roles':
      return handleListRoles(args);  
    case 'get_current_user':
      return handleGetCurrentUser();

    // Storage Consumption & Monitoring
    case 'get_storage_overview':
      return handleGetStorageOverview(args);
    case 'get_tms_storage_overview':
      return handleGetTimeMachineStorageOverview(args);
    case 'get_tms_consumption':
      return handleGetTimeMachineConsumption(args);
    case 'get_tms_storage_trend':
      return handleGetTimeMachineStorageTrend(args);
    case 'get_cluster_storage_trend':
      return handleGetClusterStorageTrend(args);
    case 'get_source_storage_trend':
      return handleGetSourceStorageTrend(args);
    case 'get_clone_storage_trend':
      return handleGetCloneStorageTrend(args);
    case 'get_tms_health_summary':
      return handleGetTmsHealthSummary(args);
    case 'get_backup_health':
      return handleGetBackupHealth(args);

    // Database Restore
    case 'restore_database':
      return handleRestoreDatabase(args);
    case 'update_time_machine':
      return handleUpdateTimeMachine(args);

    
    default:
      throw new McpError(ErrorCode.MethodNotFound, `Unknown tool: ${name}`);
  }
}


// Function to generate contextual suggestions for all profile types
async function generateSuggestions(
  args: any, 
  missingParams: any[], 
  context?: { caller: 'handleProvisionDatabase' | 'handleCreateClone' | 'other' }
) {
  const suggestions: any = {};

  for (const param of missingParams) {
    switch (param.parameter) {
      case 'softwareProfileId': {
        // Fetch software profiles with advanced filtering
        const valueType = ['versions.published', 'versions.deprecated', 'topology'];
        const value = ['true', 'false', args.clustered ? 'ALL|cluster' : 'ALL|single'];

        if (Array.isArray(args.requiredClusterIds) && args.requiredClusterIds.length > 0) {
          valueType.push('clusterAvailability.nxClusterId', 'clusterAvailability.status');
          value.push(args.requiredClusterIds.join('|'), 'ACTIVE');
        }

        const profiles = await handleListProfiles({
          engine: args.databaseType,
          type: 'Software',
          valueType: valueType.join(','),
          value: value.join(',')
        });

        suggestions.softwareProfiles = profiles.map((p: any) => ({
          id: p.id,
          name: p.name,
          engineType: p.engineType,
          dbVersion: p.dbVersion,
          topology: p.topology,
          clusterAvailability: p.clusterAvailability,
          publishedVersions: Array.isArray(p.versions)
            ? p.versions.map((v: any) => ({ id: v.id, name: v.name, dbVersion: v.dbVersion }))
            : []
        }));
        break;
      }
      case 'networkProfileId': {
        // Build advanced filtering criteria
        const valueType = ['versions.published', 'versions.deprecated', 'topology'];
        const value = ['true', 'false', args.clustered ? 'cluster' : 'ALL'];

        // If not clustered and nxClusterId is provided, filter by nxClusterId
        if (!args.clustered && args.nxClusterId) {
          valueType.push('nxClusterId');
          value.push(args.nxClusterId);
        }

        // If clustered, include cluster ID filtering in advanced filtering
        if (args.clustered && Array.isArray(args.requiredClusterIds) && args.requiredClusterIds.length > 0) {
          // For each cluster ID, add a filter for CLUSTER_ID_0, CLUSTER_ID_1, etc.
          args.requiredClusterIds.forEach((_: any, index: number) => {
            valueType.push(`versions.properties.CLUSTER_ID_${index}`);
            value.push(args.requiredClusterIds[index]);
          });
        }

        // Fetch network profiles with advanced filtering
        const profiles = await handleListProfiles({
          engine: args.databaseType,
          type: 'Network',
          valueType: valueType.join(','),
          value: value.join(',')
        });

        suggestions.networkProfiles = profiles.map((p: any) => ({
          id: p.id,
          name: p.name,
          engineType: p.engineType,
          dbVersion: p.dbVersion,
          topology: p.topology,
          description: p.description,
          publishedVersions: Array.isArray(p.versions)
            ? p.versions.map((v: any) => ({
                id: v.id,
                name: v.name,
                dbVersion: v.dbVersion,
                topology: v.topology,
                description: v.description,
                properties: v.properties
              }))
            : []
        }));
        break;
      }
      case 'dbParameterProfileId':
      case 'databaseParameterProfileId': {
        // Fetch DB parameter profiles with advanced filtering
        const profiles = await handleListProfiles({
          engine: args.databaseType,
          type: 'Database_Parameter',
          valueType: 'versions.published,versions.deprecated',
          value: 'true,false'
        });

        suggestions.dbParameterProfiles = profiles.map((p: any) => ({
          id: p.id,
          name: p.name,
          engineType: p.engineType,
          dbVersion: p.dbVersion,
          description: p.description,
          publishedVersions: Array.isArray(p.versions)
            ? p.versions.filter((v: any) => v.published && !v.deprecated).map((v: any) => ({
                id: v.id,
                name: v.name,
                dbVersion: v.dbVersion
              }))
            : []
        }));
        break;
      }
      case 'computeProfileId': {
        // Fetch all published compute profiles
        const profiles = await handleListProfiles({
          type: 'Compute',
          valueType: 'versions.published,versions.deprecated',
          value: 'true,false'
        });

        suggestions.computeProfiles = profiles.map((p: any) => ({
          id: p.id,
          name: p.name,
          description: p.description,
          publishedVersions: Array.isArray(p.versions)
            ? p.versions.map((v: any) => ({
                id: v.id,
                name: v.name,
                description: v.description
              }))
            : []
        }));
        break;
      }
      case 'timeMachineId': {
        // Fetch time machine details
        const timeMachineDetails = await handleListTimeMachines({
          status: 'READY'
        });

        suggestions.timeMachines = timeMachineDetails.map((t: any) => ({
          id: t.id,
          name: t.name,
          description: t.description,
          databaseType: t.type,
        }));
        break;
      }
      case 'nxClusterId': {
        const clusters = await handleListClusters({});
        suggestions.nxClusters = clusters.map((c: any) => ({
          id: c.id,
          name: c.name,
          description: c.description,
          databaseType: c.type,
        }));
        break;
      }
      case 'dbserverId': {        
        const dbServers: any[] = [];
         if (context?.caller === 'handleProvisionDatabase') {
          const servers = await handleListDbservers({
            loadDatabases: true,
            valueType: 'databaseType,databases,status,dbserverClusterId,eraCreated',
            value: args.databaseType + ',0,UP,null,true'            
          });
          dbServers.push(...servers);
        } else if (context?.caller === 'handleCreateClone') {
          const servers = await handleGetAuthorizedServer({
            timeMachineId: args.timeMachineId,
            usable: true
          });
          dbServers.push(...servers);
        } else {
          break; // Unknown context, skip dbserver suggestions
        } 
        suggestions.dbServers = dbServers.map((d: any) => ({
          id: d.id,
          name: d.name,
          description: d.description,
          nxClusterId: d.nxClusterId,
          properties: d.properties,
          ownerId: d.ownerId,
          dateCreated: d.dateCreated,
          dateModified: d.dateModified,
          tags: d.tags,
        }));
        break;
      }
      case 'timeMachineInfo.slaId': {
        const slas = await handleListSlas({});
        suggestions.slaPolicies = slas;
        break;
      }
    }
  }
  return suggestions;
}

async function validateParameters(
  args: any,
  inputFile: any,
  coreParams: Record<string, any>,
  infrastructureParams: Record<string, any>
): Promise<ValidationResponse> {
  // Organize parameters into required and optional based on inputFile
  const parameterClassification: ParameterClassification = {
    required: {},
    optional: {},
    engineSpecific: []
  };

  // Process parameters from inputFile
  if (inputFile && Array.isArray(inputFile.properties)) {
    inputFile.properties.forEach((prop: any) => {
      const value = args.actionArguments?.find((arg: any) => arg.name === prop.name)?.value;
      const parameter: EngineParameter = {
        value: value,
        description: prop.description || '',
        type: prop.type || 'string',
        defaultValue: prop.default_value
      };
      
      if (prop.required === 'Y') {
        parameterClassification.required[prop.name] = parameter;
      } else {
        parameterClassification.optional[prop.name] = parameter;
      }
      parameterClassification.engineSpecific.push(prop.name);
    });
  }

  // Construct the validation response
  const response: ValidationResponse = {
    status: 'user_validation_required',
    message: 'Please review and confirm these parameters before proceeding:',
    parameters: {
      core: coreParams,
      infrastructure: infrastructureParams,
      engineSpecific: {
        required: parameterClassification.required,
        optional: parameterClassification.optional
      }
    },
    validation: {
      requiredParamsPresent: Object.values(parameterClassification.required)
        .every((param: any) => param.value !== undefined),
      optionalParamsConfigured: Object.keys(parameterClassification.optional)
        .filter((key) => parameterClassification.optional[key].value !== undefined).length,
      totalOptionalParams: Object.keys(parameterClassification.optional).length
    }
  };

  // Add optional timeMachine and clustering sections if relevant
  if (args.timeMachineInfo) {
    response.parameters.timeMachine = args.timeMachineInfo;
  }

  if (args.clustered) {
    response.parameters.clustering = {
      nodeCount: args.nodeCount,
      nodes: args.nodes
    };
  }

  return response;
}

///////////////////////////////
// Database Management Handlers
///////////////////////////////
async function handleListDatabases(args: any) {
  const allDatabases = await ndbClient.get('/databases', null);
  // Map first, then apply advanced filtering
  let mapped = Array.isArray(allDatabases)
    ? allDatabases.map((db: any) => ({
        id: db.id,
        name: db.name,
        description: db.description,
        ownerId: db.ownerId,
        dateCreated: db.dateCreated,
        dateModified: db.dateModified,
        clustered: db.clustered,      
        eraCreated: db.eraCreated,
        placeholder: db.placeholder,
        databaseName: db.databaseName,
        type: db.type,
        status: db.status,
        databaseStatus: db.databaseStatus,
        dbserverLogicalClusterId: db.dbserverLogicalClusterId,
        timeMachineId: db.timeMachineId,
        timeZone: db.timeZone,
        properties: args.detailed ? db.properties : undefined,
        tags: mapTags(db.tags)
      }))
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetDatabase(args: any) {
  const params: any = {
    'value-type': args.valueType || 'id',
    'detailed': args.detailed,
    'load-dbserver-cluster': args.loadDbserverCluster,
    'load-metrics': args.loadMetrics
  };
  return await ndbClient.get(`/databases/${args.databaseId}`, params);
}

async function handleProvisionDatabase(args: any) {
  // Determine input categories based on provisioning scenario
  let category = 'db_server;database';
  if (args.clustered) {
    category = 'db_server;database;cluster;node_info';
  } else {
    category = 'db_server;database';
  }
  if (!args.createDbserver) {
    category = 'database';
  }

  // Step 1: Fetch engine-specific parameters
  const inputFile = await ndbClient.get(`/app_types/${args.databaseType}/provision/input-file`, {
    category
  });

  // Step 2: Check and collect missing resources
  const missingParams = await validateAndCollectMissingParams(args, inputFile, ProvisionDatabaseRequestSchema);

  if (missingParams.length > 0) {
    // Return a help message with missing parameters and suggestions
    return {
      status: 'validation_required',
      message: 'Some required parameters are missing. Please provide the following:',
      missingParameters: missingParams,
      suggestions: await generateSuggestions(args, missingParams, { caller: 'handleProvisionDatabase' })
    };
  }

  // Check if user validation is required (default: required unless explicitly disabled)
  if (args.requiresUserValidation !== false) {
    const coreParams = {
      databaseType: args.databaseType,
      name: args.name,
      description: args.description,
      createDbserver: args.createDbserver,
      clustered: args.clustered
    };

    const infrastructureParams = {
      dbserverId: args.dbserverId,
      softwareProfileId: args.softwareProfileId,
      softwareProfileVersionId: args.softwareProfileVersionId,
      computeProfileId: args.computeProfileId,
      networkProfileId: args.networkProfileId,
      dbParameterProfileId: args.dbParameterProfileId
    };

    return await validateParameters(args, inputFile, coreParams, infrastructureParams);
  }

  // If all parameters are present and user validation is not required, proceed with provisioning
  return await executeProvisionDatabase(args, args.testMode);
}

// Function to execute provisioning with all parameters and testMode
async function executeProvisionDatabase(args: any, testMode?: boolean) {
  // Validate args using zod schema
  const result = ProvisionDatabaseRequestSchema.safeParse(args);
  if (!result.success) {
    return {
      status: 'validation_error',
      errors: result.error.errors
    };
  }
  
  // Remove MCP-specific control parameters before sending to API
  const { requiresUserValidation, testMode: _schemaTestMode, ...apiData } = result.data;

  if (testMode) {
    return {
      status: 'test_mode',
      message: 'Test mode enabled. This is the payload that would be sent to the API.',
      payload: apiData
    };
  }
  return await ndbClient.post('/databases/provision', apiData);
}

async function handleRegisterDatabase(args: any) {
  const data = {
    databaseType: args.databaseType,
    databaseName: args.databaseName,
    vmIp: args.vmIp,
    nxClusterId: args.nxClusterId,
    actionArguments: args.actionArguments || []
  };
  return await ndbClient.post('/databases/register', data);
}

async function handleUpdateDatabase(args: any) {
  const data: any = {
    name: args.name,
    description: args.description,
    tags: args.tags,
    resetName: args.resetName !== undefined ? args.resetName : false,
    resetDescription: args.resetDescription !== undefined ? args.resetDescription : false,
    resetTags: args.resetTags !== undefined ? args.resetTags : false
  };
  return await ndbClient.patch(`/databases/${args.databaseId}`, data);
}

async function handleRemoveDatabase(args: any) {
  if (args.delete && args.remove) {
    throw new McpError(ErrorCode.InvalidParams, 'delete and remove are mutually exclusive: set only one to true.');
  }

  const data = {
    delete: args.delete || false,
    remove: args.remove || false,
    deleteTimeMachine: args.deleteTimeMachine || false
  };

  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'remove_database',
      parameters: { databaseId: args.databaseId, ...data }
    };
  }

  return await ndbClient.delete(`/databases/${args.databaseId}`, data);
}

async function handleRestoreDatabase(args: any) {
  // Validate args using the RestoreDatabaseRequestSchema
  const result = RestoreDatabaseRequestSchema.safeParse(args);
  if (!result.success) {
    return {
      status: 'validation_error',
      errors: result.error.errors
    };
  }

  const data = result.data;
  const payload = {
    userPitrTimestamp: data.userPitrTimestamp,
    snapshotId: data.snapshotId,
    actionArguments: data.actionArguments
  };

  if (data.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action overwrites the current state of the database and cannot be undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'restore_database',
      parameters: { databaseId: data.databaseId, ...payload }
    };
  }

  return await ndbClient.post(`/databases/${data.databaseId}/restore`, payload);
}


///////////////////////////////////
// Database Server Management Handlers
//////////////////////////////////////
async function handleListDbservers(args: any) {
  const params: any = {
    'load-databases': args.loadDatabases,
    'load-clones': args.loadClones
  };
  const fullList = await ndbClient.get('/dbservers', params);
  // The NDB API returns originals and clones in two separate arrays (srv.databases,
  // srv.clones) gated independently by load-databases/load-clones. Both share the same shape.
  const mapHostedDatabase = (db: any) => ({
    id: db.id,
    name: db.name,
    description: db.description,
    ownerId: db.ownerId,
    dateCreated: db.dateCreated,
    dateModified: db.dateModified,
    clustered: db.clustered,
    clone: db.clone,
    databaseName: db.databaseName,
    type: db.type,
    status: db.status,
    dbserverLogicalClusterId: db.dbserverLogicalClusterId,
    timeMachineId: db.timeMachineId,
    parentTimeMachineId: db.parentTimeMachineId,
    timeZone: db.timeZone,
    tags: mapTags(db.tags)
  });
  // Map first, then apply advanced filtering
  let mapped = Array.isArray(fullList)
    ? fullList.map((srv: any) => {
        const mapped: any = {
          id: srv.id,
          eraCreated: srv.eraCreated,
          dbserverClusterId: srv.dbserverClusterId,
          name: srv.name,
          description: srv.description,
          ipAddresses: srv.ipAddresses,
          fqdns: srv.fqdns,
          type: srv.type,
          status: srv.status,
          nxClusterId: srv.nxClusterId,
          databaseType: srv.databaseType,
          eraVersion: srv.eraVersion,
          ownerId: srv.ownerId,
          dateCreated: srv.dateCreated,
          dateModified: srv.dateModified,
          properties: mapNameValueProperties(srv.properties),
          tags: mapTags(srv.tags)
        };
        // Only include these (potentially large) nested arrays when explicitly requested.
        // databases = original (non-clone) databases hosted on this server; clones = clone
        // databases hosted on this server. The API returns them separately, not merged.
        if (args.loadDatabases === true) {
          mapped.databases = Array.isArray(srv.databases) ? srv.databases.map(mapHostedDatabase) : [];
        }
        if (args.loadClones === true) {
          mapped.clones = Array.isArray(srv.clones) ? srv.clones.map(mapHostedDatabase) : [];
        }
        return mapped;
      })
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetDbserver(args: any) {
  const params = {
    'value-type': args.valueType || 'id',
    'load-databases': args.loadDatabases,
    'load-clones': args.loadClones
  };
  return await ndbClient.get(`/dbservers/${args.dbserverId}`, params);
}

async function handleCreateDbserver(args: any) {

  // Step 1: Check and collect missing resources
  const missingParams = await validateAndCollectMissingParams(args, null, CreateDbserverRequestSchema);

  if (missingParams.length > 0) {
    // Return a help message with missing parameters and suggestions
    return {
      status: 'validation_required',
      message: 'Some required parameters are missing. Please provide the following:',
      missingParameters: missingParams,
      suggestions: await generateSuggestions(args, missingParams),
    };
  }

  // Step 2: Fetch engine-specific parameters using timeMachineId or softwareProfileId
  if (args.timeMachineId) {
    const timeMachineDetails = await ndbClient.get(`/tms/${args.timeMachineId}`);
    const databaseEngine = timeMachineDetails.type;
    args.databaseType = databaseEngine; // Ensure databaseType is set for suggestions   
  } else if (args.softwareProfileId) {
    // /profiles/{id} (path param) 500s on the NDB API; /profiles?id={id} (query param) is the working form,
    // consistent with handleGetProfile.
    const profileResult = await ndbClient.get('/profiles', { id: args.softwareProfileId });
    const softwareProfileDetails = Array.isArray(profileResult) ? profileResult[0] : profileResult;
    const databaseEngine = softwareProfileDetails?.engineType;
    args.databaseType = databaseEngine; // Ensure databaseType is set for suggestions
  } else {
    throw new McpError(ErrorCode.InvalidParams, 'Either timeMachineId or softwareProfileId must be provided.');
  }

  // Validate args using the CreateDbserverRequestSchema
  const result = CreateDbserverRequestSchema.safeParse(args);
  if (!result.success) {
    return {
      status: 'validation_error',
      errors: result.error.errors
    };
  }

  const data = result.data;

  // Check if user validation is required (default: required unless explicitly disabled)
  if (args.requiresUserValidation !== false) {
    const coreParams = {
      name: args.name,
      databaseType: args.databaseType,
      nxClusterId: args.nxClusterId
    };

    const infrastructureParams = {
      softwareProfileId: args.softwareProfileId,
      softwareProfileVersionId: args.softwareProfileVersionId,
      timeMachineId: args.timeMachineId,
      snapshotId: args.snapshotId,
      latestSnapshot: args.latestSnapshot,
      computeProfileId: args.computeProfileId,
      networkProfileId: args.networkProfileId,
      newDbServerTimeZone: args.newDbServerTimeZone
    };

    // NDB no longer exposes an input-file endpoint for dbserver-only provisioning (neither
    // /tms/{id}/dbservers/input-file nor /app_types/{type}/dbserver/input-file) — there are no
    // engine-specific parameters to collect for a standalone VM, so validateParameters gets no inputFile.
    return await validateParameters(args, null, coreParams, infrastructureParams);
  }

  // Remove MCP-specific control parameters before sending to API
  const { requiresUserValidation, ...apiData } = data;
  
  // Make the API call to create the database server if user validation is not required
  return await ndbClient.post('/dbservers/provision', apiData);
}

async function handleRegisterDbserver(args: any) {
  const data = {
    vmIp: args.vmIp,
    nxClusterUuid: args.nxClusterUuid,
    databaseType: args.databaseType,
    username: args.username,
    password: args.password,
    actionArguments: args.actionArguments || []
  };
  return await ndbClient.post('/dbservers/register', data);
}

async function handleUpdateDbserver(args: any) {
  const data: any = {
    description: args.description,
    tags: args.tags
  };
  return await ndbClient.put(`/dbservers/${args.dbserverId}`, data);
}

async function handleDeleteDbserver(args: any) {
  if (args.delete && args.remove) {
    throw new McpError(ErrorCode.InvalidParams, 'delete and remove are mutually exclusive: set only one to true.');
  }

  const data = {
    delete: args.delete || false,
    remove: args.remove || false,
    softRemove: false,
    deleteVgs: true,
    deleteVmSnapshots: true
  };

  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'delete_dbserver',
      parameters: { dbserverId: args.dbserverId, ...data }
    };
  }

  return await ndbClient.delete(`/dbservers/${args.dbserverId}`, data);
}

///////////////////////////////////
// Clone Management Handlers
///////////////////////////////////
async function handleListClones(args: any) {
  // Get all clones from NDB
  const allClones = await ndbClient.get('/clones', null);
  // Map first, then apply advanced filtering
  let mapped = Array.isArray(allClones)
    ? allClones.map((clone: any) => ({
        id: clone.id,
        name: clone.name,
        description: clone.description,
        ownerId: clone.ownerId,
        dateCreated: clone.dateCreated,
        dateModified: clone.dateModified,
        databaseName: clone.databaseName,
        type: clone.type,
        status: clone.status,
        dbserverLogicalClusterId: clone.dbserverLogicalClusterId,
        timeMachineId: clone.timeMachineId,
        parentTimeMachineId: clone.parentTimeMachineId,
        timeZone: clone.timeZone,
        tags: mapTags(clone.tags)
      }))
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetClone(args: any) {
  const params = {
    'value-type': args.valueType || 'id',
    detailed: args.detailed
  };
  return await ndbClient.get(`/clones/${args.cloneId}`, params);
}

async function handleCreateClone(args: any) {
  // Step 1: Fetch engine-specific parameters using timeMachineId
  const timeMachineDetails = await ndbClient.get(`/tms/${args.timeMachineId}`);
  args.databaseType = timeMachineDetails.type; // Ensure databaseType is set for suggestions
  let category = 'database;vm_info';
  if (args.clustered && args.createDbserver) { category = 'database;aag_node_info;logical_cluster;vm_info;cluster'; }
  else if (args.clustered && !args.createDbserver) { category = 'database;aag_node_info;logical_cluster'; }
  else if (!args.clustered && args.createDbserver) { category = 'database;vm_info'; }
  else if (!args.clustered && !args.createDbserver) { category = 'database'; }
  const inputFile = await ndbClient.get(`/tms/${args.timeMachineId}/clones/input-file`, { category });

  // Step 2: Check and collect missing resources
  const missingParams = await validateAndCollectMissingParams(args, inputFile, CreateCloneRequestSchema);

  if (missingParams.length > 0) {
    // Return a help message with missing parameters and suggestions
    return {
      status: 'validation_required',
      message: 'Some required parameters are missing. Please provide the following:',
      missingParameters: missingParams,
      suggestions: await generateSuggestions(args, missingParams, { caller: 'handleCreateClone' }),
    };
  }

  // Check if user validation is required (default: required unless explicitly disabled)
  if (args.requiresUserValidation !== false) {
    const coreParams = {
      name: args.name,
      description: args.description,
      timeMachineId: args.timeMachineId,
      createDbserver: args.createDbserver,
      clustered: args.clustered
    };

    const infrastructureParams = {
      dbserverId: args.dbserverId,
      computeProfileId: args.computeProfileId,
      networkProfileId: args.networkProfileId,
      databaseParameterProfileId: args.databaseParameterProfileId,
      lcmConfig: args.lcmConfig
    };

    return await validateParameters(args, inputFile, coreParams, infrastructureParams);
  }

  // Step 3: Execute the clone creation if user validation is not required
  // Remove MCP-specific control parameters before sending to API
  const { requiresUserValidation, ...apiData } = args;
  
  return await ndbClient.post(`/tms/${args.timeMachineId}/clones`, apiData);
}

async function handleRefreshClone(args: any) {
  const data = {
    snapshotId: args.snapshotId,
    latestSnapshot: args.latestSnapshot || false
  };
  return await ndbClient.post(`/clones/${args.cloneId}/refresh`, data);
}

async function handleDeleteClone(args: any) {
  const data = {
    delete: args.delete || false,
    remove: args.remove || false,
    deleteTimeMachine: args.deleteTimeMachine || false
  };

  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'delete_clone',
      parameters: { cloneId: args.cloneId, ...data }
    };
  }

  return await ndbClient.delete(`/clones/${args.cloneId}`, data);
}


// Time Machine Management Handlers
async function handleListTimeMachines(args: any) {
  // No params to API, always use defaults
  const allTms = await ndbClient.get('/tms', null);
  // Map first to the reduced schema to guarantee the presence of properties, then filter
  let mapped = Array.isArray(allTms)
    ? allTms.map((tm: any) => ({
        id: tm.id,
        name: tm.name,
        description: tm.description,
        databaseId: tm.databaseId,
        logDriveId: tm.logDriveId,
        type: tm.type,
        status: tm.status,
        slaId: tm.slaId,
        scheduleId: tm.scheduleId,
        ownerId: tm.ownerId,
        dateCreated: tm.dateCreated,
        dateModified: tm.dateModified,
        properties: Array.isArray(tm.properties)
          ? tm.properties.map((p: any) => ({
              ref_id: p.ref_id,
              name: p.name,
              value: p.value,
              secure: p.secure ?? false,
              description: p.description
            }))
          : [],
        zeroSla: tm.zeroSla ?? false,
        slaSet: tm.slaSet ?? false,
        continuousRecoveryEnabled: tm.continuousRecoveryEnabled ?? false,
        snapshotableState: tm.snapshotableState ?? false,
        tags: mapTags(tm.tags)
      }))
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetTimeMachine(args: any) {
  const params = {
    'value-type': args.valueType || 'id',
    detailed: args.detailed
  };
  return await ndbClient.get(`/tms/${args.timeMachineId}`, params);
}

async function handleGetTimeMachineCapability(args: any) {
  const params = {
    'time-zone': args.timeZone || 'UTC',
    'load-health': args.loadHealth || false
  };
  return await ndbClient.get(`/tms/${args.timeMachineId}/capability`, params);
}

async function handlePauseTimeMachine(args: any) {
  const data = {
    forced: args.forced || false,
    reason: args.reason
  };
  return await ndbClient.patch(`/tms/${args.timeMachineId}/pause`, data);
}

async function handleResumeTimeMachine(args: any) {
  const data = {
    resetCapability: args.resetCapability || false
  };
  return await ndbClient.patch(`/tms/${args.timeMachineId}/resume`, data);
}

async function handleUpdateTimeMachine(args: any) {
  const result = UpdateTimeMachineRequestSchema.safeParse(args);
  if (!result.success) {
    return {
      status: 'validation_error',
      errors: result.error.errors,
    };
  }

  const { timemachine_id, ...data } = result.data;
  return await ndbClient.patch(`/tms/${timemachine_id}`, data);
}

// Add Authorized Server to Time Machine
async function handleAddAuthorizedServer(args: any) {
  const { timeMachineId, dbserverIds } = args;

  // Validate input
  if (!timeMachineId || !Array.isArray(dbserverIds) || dbserverIds.length === 0) {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid input: timeMachineId and dbserverIds are required.');
  }

  // Make the API call to add authorized servers
  return await ndbClient.post(`/tms/${timeMachineId}/dbservers`, dbserverIds);
}

// Get Authorized Server for Time Machine
async function handleGetAuthorizedServer(args: any) {
  const { timeMachineId, usable = false } = args;

  // Validate input
  if (!timeMachineId) {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid input: timeMachineId is required.');
  }

  // Make the API call to retrieve authorized servers
  return await ndbClient.get(`/tms/${timeMachineId}/candidate-dbservers`, {
    usable
  });
}

// Add these handlers with the other Time Machine Management Handlers section

async function handleGetTimeMachineAccess(args: any) {
  const { timeMachineId } = args;

  // Validate input
  if (!timeMachineId) {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid input: timeMachineId is required.');
  }

  // Make the API call to retrieve cluster access
  return await ndbClient.get(`/tms/${timeMachineId}/clusters`);
}

async function handleGrantTimeMachineAccess(args: any) {
  const { timeMachineId, nxClusterId, slaId } = args;

  // Validate input
  if (!timeMachineId || !nxClusterId || !slaId) {
    throw new McpError(ErrorCode.InvalidParams, 'Invalid input: timeMachineId, nxClusterId, and slaId are required.');
  }

  // Prepare the request data
  const data = {
    nxClusterId,
    slaId,
    type: 'OTHER' // Assuming 'OTHER' is a valid type; adjust as necessary
  };

  // Make the API call to grant cluster access
  return await ndbClient.post(`/tms/${timeMachineId}/clusters`, data);
}

async function handleGetTmsHealthSummary(args: any) {
  return await ndbClient.get('/tms/health/summary');
}

async function handleGetBackupHealth(args: any) {
  return await ndbClient.get(`/tms/${args.timeMachineId}/backup-health`);
}

// Snapshot Management Handlers
async function handleListSnapshots(args: any) {
  // Liste des valueType supportés côté API
  const apiKeys = [
    'type',
    'status',
    'protection-domain-id',
    'database-node',
    'snapshot-id',
    'time-machine',
    'latest'
  ];
  let apiValueTypes: string[] = [];
  let apiValues: string[] = [];
  let localValueTypes: string[] = [];
  let localValues: string[] = [];

  if (args.valueType && args.value) {
    const keys = args.valueType.split(',').map((k: string) => k.trim());
    const values = args.value.split(',').map((v: string) => v.trim());
    for (let i = 0; i < keys.length; i++) {
      if (apiKeys.includes(keys[i])) {
        apiValueTypes.push(keys[i]);
        apiValues.push(values[i]);
      } else {
        localValueTypes.push(keys[i]);
        localValues.push(values[i]);
      }
    }
  }

  // Prépare les paramètres API uniquement avec les filtres supportés
  // Note: limit/offset are applied after local filtering (see paginate() below),
  // not forwarded to the API, to stay consistent with the other list_* tools.
  const params: any = {
    'database-ids': args.databaseIds
  };
  if (apiValueTypes.length > 0) {
    params['value-type'] = apiValueTypes.join(',');
    params['value'] = apiValues.join(',');
  }

  const snapshots = await ndbClient.get('/snapshots', params);
  // Mapping réduit selon le schéma fourni
  let mapped = Array.isArray(snapshots)
    ? snapshots.map((s: any) => ({
        id: s.id,
        name: s.name,
        description: s.description,
        ownerId: s.ownerId,
        dateCreated: s.dateCreated,
        dateModified: s.dateModified,
        queryCount: s.queryCount,
        snapshotId: s.snapshotId,
        snapshotUuid: s.snapshotUuid,
        protectionDomainId: s.protectionDomainId,
        timeMachineId: s.timeMachineId,
        databaseNodeId: s.databaseNodeId,
        appInfoVersion: s.appInfoVersion,
        status: s.status,
        type: s.type,
        snapshotTimeStamp: s.snapshotTimeStamp,
        snapshotSize: s.snapshotSize,
        fromTimeStamp: s.fromTimeStamp,
        toTimeStamp: s.toTimeStamp,
        tags: mapTags(s.tags)
      }))
    : [];
  // Only local advanced filtering on valueType not supported by the API
  let filtered =
    localValueTypes.length > 0
      ? advancedFilter(mapped, localValueTypes.join(','), localValues.join(','))
      : mapped;
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetSnapshot(args: any) {
  const params = {
    'time-zone': args.timeZone || 'UTC'
  };
  return await ndbClient.get(`/snapshots/${args.snapshotId}`, params);
}

async function handleTakeSnapshot(args: any) {
  const data = {
    name: args.name,
    lcmConfig: args.expireInDays ? {
      snapshotLCMConfig: {
        expiryDetails: {
          expireInDays: args.expireInDays
        }
      }
    } : undefined
  };
  return await ndbClient.post(`/tms/${args.timeMachineId}/snapshots`, data);
}

async function handleDeleteSnapshot(args: any) {
  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'delete_snapshot',
      parameters: { snapshotId: args.snapshotId }
    };
  }

  return await ndbClient.delete(`/snapshots/${args.snapshotId}`);
}

async function handleReplicateSnapshot(args: any) {
  const { timeMachineId, snapshotId, nxClusterIds } = args;
  return await ndbClient.post(
    `/tms/${timeMachineId}/snapshots/${snapshotId}/replicate`,
    { nxClusterIds }
  );
}

// Infrastructure Handlers
async function handleListClusters(args: any) {
  // Appel API sans paramètre
  const allClusters = await ndbClient.get('/clusters', null);
  // Mapping réduit selon le schéma demandé
  let mapped = Array.isArray(allClusters)
    ? allClusters.map((c: any) => ({
        id: c.id,
        name: c.name,
        uniqueName: c.uniqueName,
        ipAddresses: Array.isArray(c.ipAddresses) ? c.ipAddresses : [],
        fqdns: Array.isArray(c.fqdns) ? c.fqdns : [],
        description: c.description,
        cloudType: c.cloudType,
        dateCreated: c.dateCreated,
        dateModified: c.dateModified,
        ownerId: c.ownerId,
        status: c.status,
        version: c.version,
        hypervisorType: c.hypervisorType,
        hypervisorVersion: c.hypervisorVersion
      }))
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetCluster(args: any) {
  return await ndbClient.get(`/clusters/${args.clusterId}`);
}

async function handleGetClusterByName(args: any) {
  if (!args.clusterName) {
    throw new McpError(ErrorCode.InvalidParams, 'clusterName is required');
  }
  return await ndbClient.get(`/clusters/name/${encodeURIComponent(args.clusterName)}`);
}

async function handleListProfiles(args: any) {
  const params = {
    engine: args.engine,
    type: args.type
  };
  let profiles = await ndbClient.get('/profiles', params);
  // Mapping d'abord, puis filtrage avancé
  let mapped = Array.isArray(profiles)
    ? profiles.map((p: any) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        dateCreated: p.dateCreated,
        dateModified: p.dateModified,
        owner: p.owner,
        engineType: p.engineType,
        type: p.type,
        nxClusterId: p.nxClusterId,
        topology: p.topology,
        dbVersion: p.dbVersion,
        systemProfile: p.systemProfile ?? false,
        latestVersion: p.latestVersion,
        latestVersionId: p.latestVersionId,
        versions: Array.isArray(p.versions)
          ? p.versions.map((v: any) => ({
              id: v.id,
              name: v.name,
              description: v.description,
              dateCreated: v.dateCreated,
              dateModified: v.dateModified,
              owner: v.owner,
              engineType: v.engineType,
              type: v.type,
              nxClusterId: v.nxClusterId,
              topology: v.topology,
              dbVersion: v.dbVersion,
              systemProfile: v.systemProfile ?? false,
              assocDbServers: Array.isArray(v.assocDbServers) ? v.assocDbServers : [],
              assocDatabases: Array.isArray(v.assocDatabases) ? v.assocDatabases : [],
              version: v.version,
              profileId: v.profileId,
              published: v.published ?? false,
              deprecated: v.deprecated ?? false,
              properties: mapNameValueProperties(v.properties)
            }))
          : [],
        clusterAvailability: Array.isArray(p.clusterAvailability) 
          ? p.clusterAvailability.map((ca: any) => ({
              nxClusterId: ca.nxClusterId,
              status: ca.status
              })) : []
      }))
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleGetProfile(args: any) {
  const params = {
    id: args.byName ? undefined : args.profileId,
    name: args.byName ? args.profileId : undefined,
    engine: args.engine,
    type: args.type
  };
  
  // Filter out undefined values
  const filteredParams = Object.fromEntries(
    Object.entries(params).filter(([_, value]) => value !== undefined)
  );
  
  const profiles = await ndbClient.get('/profiles', filteredParams);

  // Always return the full object(s) as received from the API
  if (Array.isArray(profiles)) {
    if (profiles.length === 1) {
      return profiles[0]; // full details, including versions
    } else if (profiles.length === 0) {
      throw new McpError(ErrorCode.InvalidRequest, `Profile not found: ${args.profileId}`);
    } else {
      // Multiple matches - return all for user to choose, with full details
      return profiles;
    }
  }
  return profiles; // full details if not an array
}

async function handleListSlas(args: any) {
  return await ndbClient.get('/slas');
}

async function handleGetSla(args: any) {
  const endpoint = args.byName ? `/slas/name/${args.slaId}` : `/slas/${args.slaId}`;
  return await ndbClient.get(endpoint);
}

// Operations and Monitoring Handlers
async function handleListOperations(args: any) {
  const params: any = {};
  if (args.dbserverId) params['dbserver-id'] = args.dbserverId;
  if (args['eraServer'] !== undefined) params['era-server'] = args['eraServer'];
  if (args.ip) params['ip'] = args.ip;
  if (args.clientId) params['client-id'] = args.clientId;
  if (args.status) params['status'] = args.status;
  if (args.type) params['type'] = args.type;
  if (args.hideSubops !== undefined) params['hide-subops'] = args.hideSubops;
  if (args.systemTriggered !== undefined) params['system-triggered'] = args.systemTriggered;
  if (args.userTriggered !== undefined) params['user-triggered'] = args.userTriggered;
  if (args.scheduled !== undefined) params['scheduled'] = args.scheduled;
  if (args.dateSubmitted) params['date-submitted'] = args.dateSubmitted;
  if (args.fromTime) params['from-time'] = args.fromTime;
  if (args.toTime) params['to-time'] = args.toTime;
  if (args.days) params['days'] = args.days;
  if (args.entityId) params['entity-id'] = args.entityId;
  if (args.entityName) params['entity-name'] = args.entityName;
  if (args.entityType) params['entity-type'] = args.entityType;
  if (args.timeZone) params['time-zone'] = args.timeZone;
  if (args.descending !== undefined) params['descending'] = args.descending;
  if (args.operationId) params['operation-id'] = args.operationId;
  if (args.timestamp) params['timestamp'] = args.timestamp;
  if (args.limit) params['limit'] = args.limit;
  return await ndbClient.get('/operations/short-info', params);
}

async function handleGetOperation(args: any) {
  const params = {
    'time-zone': args.timeZone || 'UTC'
  };
  return await ndbClient.get(`/operations/${args.operationId}`, params);
}

async function handleListAlerts(args: any) {
  const params = {
    resolved: args.resolved,
    timeInterval: args.timeInterval
  };
  const apiResult = await ndbClient.get('/alerts', params);
  // If the result has an 'entities' array, use it; otherwise, use the result directly
  const alerts = Array.isArray(apiResult?.entities) ? apiResult.entities : apiResult;
  // Reduced mapping (adapt to typical NDB alert fields)
  let mapped = Array.isArray(alerts)
    ? alerts.map((a: any) => ({
        id: a.id,
        name: a.name,
        description: a.description,
        status: a.status,
        severity: a.severity,
        type: a.type,
        entityType: a.entityType,
        entityId: a.entityId,
        entityName: a.entityName,
        dateCreated: a.dateCreated,
        dateModified: a.dateModified,
        resolved: a.resolved,
        resolution: a.resolution,
        acknowledged: a.acknowledged,
        acknowledgedBy: a.acknowledgedBy,
        acknowledgedAt: a.acknowledgedAt
      }))
    : [];
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

// Get full details for a single alert by alertId
async function handleGetAlert(args: any) {
  return await ndbClient.get(`/alerts/${args.alertId}`);
}

// List all NDB users with advanced filtering using valueType/value
async function handleListUsers(args: any) {
  const users = await ndbClient.get('/users');
  // Mapping réduit (garde les champs principaux)
  let mapped = Array.isArray(users)
    ? users.map((user: any) => ({
        id: user.id,
        username: user.username,
        email: user.email,
        isExternalAuth: user.isExternalAuth,
        passwordExpired: user.passwordExpired,
        roles: user.roles
      }))
    : [];
  // Filtrage avancé (supporte booléens, arrays, etc.)
  let filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

// Get full details for a single user by userId
async function handleGetUser(args: any) {
  return await ndbClient.get(`/users/${args.userId}`);
}
// List all roles
async function handleListRoles(args: any) {
  // No args needed for this endpoint
  return await ndbClient.get('/roles', null);
}

// Handler for /users/me endpoint
async function handleGetCurrentUser() {
  return await ndbClient.get('/users/me');
}

///////////////////////////////////
// Tag Management Handlers
///////////////////////////////////
async function handleListTags(args: any) {
  // Only entityType is a reliable server-side filter for this endpoint; the NDB API's
  // combined id/name filtering is buggy (can cross-match the wrong entityType), so
  // id/name are applied client-side on the full result instead.
  const params: any = {};
  if (args.entityType) params.entityType = args.entityType;

  const allTags = await ndbClient.get('/tags', params);
  let tags = Array.isArray(allTags) ? allTags : [];

  if (args.id) tags = tags.filter((t: any) => t.id === args.id);
  if (args.name) tags = tags.filter((t: any) => t.name === args.name);

  return tags;
}

async function handleCreateTag(args: any) {
  const data = {
    name: args.name,
    entityType: args.entityType,
    description: args.description || '',
    required: args.required !== undefined ? args.required : false,
    status: args.status || 'ENABLED'
  };
  return await ndbClient.post('/tags', data);
}

async function handleUpdateTag(args: any) {
  const data: any = {
    name: args.name,
    owner: args.owner,
    description: args.description,
    required: args.required,
    status: args.status
  };
  // Remove undefined fields to avoid sending them to API
  Object.keys(data).forEach(key => data[key] === undefined && delete data[key]);
  return await ndbClient.put(`/tags/${args.id}`, data);
}

async function handleDeleteTag(args: any) {
  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'delete_tag',
      parameters: { id: args.id }
    };
  }

  return await ndbClient.delete(`/tags/${args.id}`);
}

///////////////////////////////////
// Storage Consumption & Monitoring Handlers
///////////////////////////////////
async function handleGetStorageOverview(args: any) {
  return await ndbClient.get('/storage/overview');
}

async function handleGetTimeMachineStorageOverview(args: any) {
  const params: any = {};
  if (args.viewType) params.viewType = args.viewType;
  return await ndbClient.get('/storage/tms/overview', params);
}

async function handleGetTimeMachineConsumption(args: any) {
  return await ndbClient.get(`/storage/tms/${args.timeMachineId}/consumption`);
}

async function handleGetTimeMachineStorageTrend(args: any) {
  const params: any = {};
  if (args.trendEntity) params.tmEntity = args.trendEntity;
  if (args.limitDays) params.limit = args.limitDays;
  return await ndbClient.get(`/storage/tms/${args.timeMachineId}/clusters/${args.clusterId}/trend`, params);
}

async function handleGetClusterStorageTrend(args: any) {
  const params: any = {};
  if (args.trendEntity) params.tmEntity = args.trendEntity;
  if (args.limitDays) params.limit = args.limitDays;
  return await ndbClient.get(`/storage/clusters/${args.clusterId}/trend`, params);
}

async function handleGetSourceStorageTrend(args: any) {
  const params: any = {};
  if (args.trendEntity) params.tmEntity = args.trendEntity;
  if (args.limitDays) params.limit = args.limitDays;
  return await ndbClient.get(`/storage/sources/${args.sourceId}/trend`, params);
}

async function handleGetCloneStorageTrend(args: any) {
  const params: any = {};
  if (args.trendEntity) params.tmEntity = args.trendEntity;
  if (args.limitDays) params.limit = args.limitDays;
  return await ndbClient.get(`/storage/clones/${args.cloneId}/trend`, params);
}

// Start the server
async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('🚀 NDB MCP Server running on stdio');
}

main().catch((error) => {
  console.error('❌ Failed to start server:', error);
  process.exit(1);
});
