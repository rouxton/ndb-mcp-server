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
import { advancedFilter, validateAndCollectMissingParams, mapTags, mapNameValueProperties, paginate, mapOperationStatus } from './utils.js';
import { ProvisionDatabaseRequestSchema, RestoreDatabaseRequestSchema, UpdateTimeMachineRequestSchema, CreateCloneRequestSchema, CreateDbserverRequestSchema } from './schemas.js';
import {
  loadCustomInstructions,
  generateSystemPrompt
} from './custom_instructions.js';

// Load custom instructions before constructing the server: the policy text below
// is passed to the SDK via the `instructions` option, negotiated during initialize.
const customInstructionsConfig = loadCustomInstructions();

// Set by the configuration wizard for named (non-default) environments, so a server
// process can identify which NDB environment it's connected to when several are
// configured as separate MCP server entries (each process only ever knows its own).
const environmentName = process.env.NDB_ENVIRONMENT_NAME;
const environmentLine = environmentName
  ? `\nThis server instance is connected to the NDB environment named "${environmentName}".\n`
  : '';

// Initialize the NDB client early: building the server `instructions` below preloads the
// connected user's context (see preloadUserContext), which needs the client to be ready.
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

// Identity of the connected NDB user, resolved once at startup. `null` means the preload didn't
// complete (timeout / network / auth error) and every consumer degrades to the pre-existing
// behaviour (LLM calls get_current_user on demand).
interface PreloadedUser {
  id: string;
  username: string;
  roleNames: string[];
  isExternalAuth: boolean;
}

// Best-effort preload of the connected NDB user's identity and role names. Purpose: let the LLM
// resolve identity-relative requests ("the databases I created") without a per-session
// get_current_user round-trip. Strictly advisory context: NDB itself remains the sole authority
// that enforces authorization — this never gates tool calls server-side.
//
// Bounded by `timeoutMs` and fully fault-tolerant: on timeout, network failure, or auth error it
// resolves to `null` and consumers fall back to get_current_user on demand. A slow or unavailable
// NDB at startup therefore degrades this feature gracefully and never blocks the server starting.
async function preloadUserContext(client: NDBClient, timeoutMs: number): Promise<PreloadedUser | null> {
  const load = async (): Promise<PreloadedUser | null> => {
    // /users/me and /roles are independent, so fire them concurrently: the preload is then bounded
    // by the slower single call, not the sum of both, which keeps it comfortably inside the startup
    // timeout. /roles is only needed to turn role UUIDs into readable names — if it fails we degrade
    // to the raw UUIDs from /users/me rather than dropping the whole identity.
    const [me, roles] = await Promise.all([
      client.get('/users/me'),
      client.get('/roles', null).catch(() => null),
    ]);
    if (!me || !me.username) {
      return null;
    }
    let roleNames: string[] = Array.isArray(me.roles) ? me.roles : [];
    if (Array.isArray(roles) && Array.isArray(me.roles)) {
      const nameById = new Map(roles.map((r: any) => [r.id, r.name]));
      roleNames = me.roles.map((id: string) => nameById.get(id) || id);
    }
    return { id: me.id, username: me.username, roleNames, isExternalAuth: !!me.isExternalAuth };
  };

  // Catch on the load promise itself (not just around Promise.race): when the timeout wins the
  // race, this promise stays pending and its later rejection — e.g. axios' own 30s connection
  // timeout against an unreachable NDB — would otherwise surface as an unhandled rejection long
  // after startup and can terminate the process on recent Node. Swallowing it here keeps the
  // fallback silent and the process alive.
  const loadPromise = load().catch((error) => {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`⚠️  User context preload failed (${message}); LLM will use get_current_user on demand`);
    return null;
  });

  let timer: ReturnType<typeof setTimeout>;
  const timeout = new Promise<null>((resolve) => {
    timer = setTimeout(() => {
      console.error(`⚠️  User context preload timed out after ${timeoutMs}ms; LLM will use get_current_user on demand`);
      resolve(null);
    }, timeoutMs);
  });

  const result = await Promise.race([loadPromise, timeout]);
  clearTimeout(timer!);
  return result;
}

const preloadedUser = await preloadUserContext(ndbClient, 3000);

// Loud, greppable startup marker so the effect of the preload is visible in the client's MCP log
// (e.g. Claude Desktop's mcp-server-ndb.log) without guessing.
const envLogLabel = environmentName ? ` for environment "${environmentName}"` : '';
if (preloadedUser) {
  console.error(`👤 Caller identity preloaded${envLogLabel}: ${preloadedUser.username} (id ${preloadedUser.id}; roles: ${preloadedUser.roleNames.join(', ') || 'unknown'}) — identity hint attached to get_current_user description`);
} else {
  console.error(`👤 No caller identity preloaded${envLogLabel} (timeout/error) — get_current_user remains callable on demand`);
}

// Full identity block for the server `instructions` field. Reaches the model on clients that
// surface server instructions (e.g. Claude Code) — free where supported, ignored where not.
const userContextBlock = preloadedUser
  ? `
Connected NDB user (preloaded at server startup on ${new Date().toISOString()}; may be stale):
- Username: ${preloadedUser.username} (id: ${preloadedUser.id})
- Role(s): ${preloadedUser.roleNames.length > 0 ? preloadedUser.roleNames.join(', ') : 'unknown'}
- Authentication: ${preloadedUser.isExternalAuth ? 'external directory (e.g. Active Directory)' : 'local'}
Use this to resolve identity-relative requests directly (e.g. "the databases I own" → filter listings by ownerId = ${preloadedUser.id}). These privileges are advisory only: if a requested operation does not appear to be covered by the user's role(s), warn the user before attempting the call, but do not refuse to try if they confirm — NDB remains the authority that actually enforces authorization. If an operation is privilege-sensitive and this context might be stale, re-verify with get_current_user first.
`
  : '';

// Concise identity reminder appended to a SINGLE tool description — get_current_user, the natural
// home for "who am I". Tool definitions (name + description + schema) are the one channel
// guaranteed to reach the model on every MCP client: the whole tool list is always in context on
// every request, so a hint placed on one tool is ambient for all of them. This is unlike the
// server `instructions` field, which Claude Desktop does not surface to the model. Placing it here
// (rather than on each listing tool) is what makes "the databases I created" resolve without a
// get_current_user round-trip, on Desktop included. Empty when the preload failed, so nothing is
// appended and behaviour falls back to calling get_current_user on demand.
// Environment-scoping fragments: this process serves exactly one NDB environment (one process per
// environment — multi-env is separate `ndb-<name>` server entries, each with its own credentials
// and identity). When a name is set, the hint self-labels so that, if several NDB servers are
// connected at once, the model can tell which identity belongs to which environment and never
// applies an ownerId from one environment to another environment's tools. Empty in the default
// single-environment case, keeping the wording unchanged there.
const envHintLabel = environmentName ? ` for the NDB environment "${environmentName}"` : '';
const envHintScopeNote = environmentName
  ? ` This id belongs to the "${environmentName}" environment only — never apply it to another environment's tools; if several NDB environments are connected and the request doesn't say which, ask first.`
  : '';
const identityToolHint = preloadedUser
  ? `\n\nCALLER IDENTITY${envHintLabel} (preloaded at server startup — you ALREADY have this; do NOT call this tool merely to learn who the user is, only to refresh if the context might be stale): the connected NDB user is "${preloadedUser.username}", id "${preloadedUser.id}", role(s): ${preloadedUser.roleNames.length > 0 ? preloadedUser.roleNames.join(', ') : 'unknown'}. When the user refers to their OWN entities — "my databases", "the clones I created", "mine", "that I own" — filter the relevant listing tool (list_databases, list_clones, list_snapshots, list_time_machines) by ownerId="${preloadedUser.id}" (owner is the best available proxy for creator).${envHintScopeNote} These privileges are advisory only: if a requested operation does not appear covered by the user's role(s), warn before attempting but do not refuse if they confirm — NDB enforces the real authorization.`
  : '';

const serverInstructions = `NDB MCP Server for managing Nutanix Database Service (NDB) with custom instructions support.
It provides multiple tools to manage databases, clones, snapshots, and infrastructure through natural language commands.
${environmentLine}${userContextBlock}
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
- **CRITICAL** : Never fabricate an error code, root cause, or remediation advice. If a tool call fails, quote the exact error message/code the tool actually returned — do not paraphrase it into a more plausible-sounding explanation or invent technical detail (e.g. an API parameter, an internal error code, a system limitation) that wasn't in that message. If a tool call succeeds, do not report an error or limitation that didn't happen, even if a similar-sounding issue seems plausible.
- If you need to make changes to the request, explain the changes to the user and ask for confirmation before proceeding.
- When a read-only request is ambiguous about scope (e.g. "databases on this server" could mean original databases only, clones only, or both — see list_dbservers/get_dbserver's independent loadDatabases/loadClones flags), ask the user to confirm the intended scope before querying with a default that silently narrows it. A silently incomplete answer (e.g. omitting all clones because loadClones wasn't set) is worse than one extra clarifying question.
- Follow any custom instructions listed below.
- When a password or sensitive information is required, always ask the user to provide it and generate one only if he askes for it
- If more than one NDB MCP server is connected at once (e.g. separate dev/staging/prod environments, each its own server process), and the user's request doesn't say which one to use, ask which environment before proceeding — never pick one silently, even if one seems like a reasonable default.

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

///////////////////////////////////
// Infrastructure & Reference Data (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_clusters',
  {
    description: `Get list of all Nutanix clusters with advanced filtering and reduced schema mapping. Returns only the most relevant fields for each cluster.

**Returned fields:**
- id: string
- name: string
- uniqueName: string
- ipAddresses: string[]
- fqdns: string[]
- description: string
- cloudType: string
- dateCreated: string
- dateModified: string
- ownerId: string
- status: string
- version: string
- hypervisorType: string
- hypervisorVersion: string

**Advanced Filtering:**
- Use valueType/value to filter the result set after mapping. Supports all returned fields, including array length (e.g. ipAddresses, fqdns).
- Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers, dotted versions, and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.
- Multiple filters: combine with comma-separated valueType/value pairs
- Examples:
  - Find clusters with name containing 'prod': valueType="name", value="*prod*"
  - Find clusters with more than one IP: valueType="ipAddresses", value=">1"
  - Find clusters not in READY status: valueType="status", value="!READY"
  - Find clusters created after 2024-01-01: valueType="dateCreated", value=">2024-01-01"
  - Find clusters running AOS 6.5 or higher: valueType="version", value=">=6.5"
- **Unsure of an exact field name or its value format?** Call this tool once with limit=1 to sample a real record before refining your filter.

**Performance Note:** Always use specific filters to reduce result set size in large environments.
`,
    inputSchema: {
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "name", "status,cloudType")').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType. Use operators: !value (not), >value/<value (comparison), *value* (contains).').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListClusters)
);

server.registerTool(
  'get_cluster',
  {
    description: 'Get full details for a single Nutanix cluster by ID. Use list_clusters with filters instead when looking at more than one cluster.',
    inputSchema: {
      clusterId: z.string().describe('Cluster ID')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetCluster)
);

server.registerTool(
  'get_cluster_by_name',
  {
    description: 'Get full details for a single Nutanix cluster by name, as an alternative to get_cluster when only the name is known.',
    inputSchema: {
      clusterName: z.string().describe('Cluster name')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetClusterByName)
);

server.registerTool(
  'list_profiles',
  {
    description: `Get a list of all profiles with advanced filtering options.

**Profile types:**
- **Software**: The image that will be used to create the database (e.g. a specific version of PostgreSQL, Oracle, etc.).
- **Compute**: The resources that will be allocated to the database (CPU, RAM, etc.). Compute profiles are database engine agnostic, meaning they can be used for any database engine.
- **Network**: The network configuration that will be applied to the database (VLAN, subnet, etc.).
- **Database_Parameter**: The database parameters that will be applied to the database (init parameters, tuning, etc.).
- **WindowsDomain**: The Windows domain configuration for SQL Server databases (engine will always be sqlserver_database).

**API-side filtering parameters:**
- **engine**: Filter by database engine (e.g. postgres_database, oracle_database, etc.)
- **type**: Filter by profile type (Software, Compute, Network, Database_Parameter)

These parameters are sent directly to the NDB API to reduce the result set before advanced filtering is applied.

**Advanced Filtering (MCP server-side):**
- Use valueType/value to filter the result set returned by the API before sending to the LLM.
- Supports filtering on top-level profile fields and nested properties of versions (e.g. versions.name, versions.published, versions.length).
- Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers, dotted versions, and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.
- Multiple filters: combine with comma-separated valueType/value pairs
- Example: Find all user-defined PostgreSQL software profiles with at least 2 published versions: valueType="engineType,type,systemProfile,versions.length,versions.published", value="postgres_database,Software,false,>=2,true"
- **Unsure of an exact field name or its value format?** Call this tool once with limit=1 and engine/type filters to sample a real profile before refining your filter.

**Available valueType fields:**
- **id, name, description, owner, engineType, type, nxClusterId, dbVersion, systemProfile, dateCreated, dateModified** (top-level)
- **versions.length**: Number of versions
- **versions.<property>**: Any property of a version (e.g. versions.name, versions.published, versions.version)
- **versions.properties.<name>**: A named engine-specific property of a version's own properties array (name/value pairs, e.g. version-specific settings) — sample first (limit=1) if the exact name is unknown

**Returned fields:**
- Only the following fields are included: id, name, description, dateCreated, dateModified, owner, engineType, type, nxClusterId, topology, dbVersion, systemProfile, assocDbServers, assocDatabases, latestVersion, latestVersionId, versions (with the same fields for each version).

**Use Cases:**
- List all available software or compute profiles for a given engine
- Filter profiles by owner, type, or cluster
- Search for profiles with specific naming patterns
- Filter on the number or properties of versions (e.g. only profiles with published versions)
- Get a concise overview of profile versions and their publication status
`,
    inputSchema: {
      engine: z.enum(['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database']).describe('Filter by database engine').optional(),
      type: z.enum(['Software', 'Compute', 'Network', 'Database_Parameter', 'WindowsDomain']).describe('Filter by profile type').optional(),
      valueType: z.string().describe('Comma-separated list of fields to filter on (e.g. "name,type,systemProfile")').optional(),
      value: z.string().describe('Comma-separated list of values to filter by (e.g. "*prod*,Software,false")').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListProfiles)
);

server.registerTool(
  'get_profile',
  {
    description: 'Get full details for a single profile (Software, Compute, Network, or Database_Parameter) by ID or name, including all its versions. Use list_profiles with filters instead when looking at more than one profile.',
    inputSchema: {
      profileId: z.string().describe('Profile ID or name'),
      byName: z.boolean().describe('Whether to search by name instead of ID').default(false),
      engine: z.enum(['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database']).describe('Filter by database engine (required when searching by name)').optional(),
      type: z.enum(['Software', 'Compute', 'Network', 'Database_Parameter']).describe('Filter by profile type (required when searching by name)').optional()
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetProfile)
);

server.registerTool(
  'list_slas',
  {
    description: 'Get the list of all SLA policies defined in NDB, each describing a backup frequency and retention duration. Use get_sla for full details on a single policy.',
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListSlas)
);

server.registerTool(
  'get_sla',
  {
    description: 'Get full details for a single SLA policy by ID or name.',
    inputSchema: {
      slaId: z.string().describe('SLA ID or name'),
      byName: z.boolean().describe('Whether to search by name instead of ID').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetSla)
);

server.registerTool(
  'list_operations',
  {
    description: `Get list of operations (short info) with all supported filters from the NDB API.

All filters below are native to the NDB API (applied server-side before results are returned) — there is no local/aval valueType-value filtering on this tool.

**Available parameters:**
- dbserverId: Filter by database server ID
- eraServer: Filter by era server (boolean)
- ip: Filter by IP address
- clientId: Filter by client ID
- status: Filter by operation status. Accepts readable names (case-insensitive: "Failed", "Success", "Running", "Not Yet Started", etc.) which are mapped to the numeric code NDB's API actually expects. Valid names: None, Running, Stopped, Suspended, Failed, Success, Paused, Resumed, Unassigned, Expired, Not Yet Started, Skipped, Not Initialized, Scheduled, EA Held, Deprecated, EA Switching, Completed With Warning. Sending an unrecognized/non-numeric value straight to the API causes an ERA-SQL-0000001 internal error rather than a clean validation error, so always use one of these names or a numeric code 0-17.
- type: Filter by operation type
- hideSubops: Hide sub-operations (boolean)
- systemTriggered: Filter by system-triggered operations (boolean)
- userTriggered: Filter by user-triggered operations (boolean)
- scheduled: Filter by scheduled operations (boolean)
- dateSubmitted: Filter by submission date (string)
- fromTime: Filter by start time (string)
- toTime: Filter by end time (string)
- days: Number of days to look back (string)
- entityId: Filter by entity ID
- entityName: Filter by entity name
- entityType: Filter by entity type
- timeZone: Time zone for timestamps (default: UTC)
- descending: Sort descending (boolean)
- operationId: Filter by operation ID
- timestamp: Filter by timestamp (string)
- limit: Limit number of results (string)

**Example usage:**
- List all failed operations in the last 7 days: status="Failed", days="7"
- List operations for a specific database: entityId="<db-id>"
- List only user-triggered operations: userTriggered=true
`,
    inputSchema: {
      dbserverId: z.string().describe('Filter by database server ID').optional(),
      eraServer: z.boolean().describe('Filter by era server').optional(),
      ip: z.string().describe('Filter by IP address').optional(),
      clientId: z.string().describe('Filter by client ID').optional(),
      status: z.string().describe('Filter by operation status. Readable name (e.g. "Failed", "Success", "Running") or numeric code 0-17 — readable names are mapped to the code the NDB API requires.').optional(),
      type: z.string().describe('Filter by operation type').optional(),
      hideSubops: z.boolean().describe('Hide sub-operations').optional(),
      systemTriggered: z.boolean().describe('Filter by system-triggered operations').optional(),
      userTriggered: z.boolean().describe('Filter by user-triggered operations').optional(),
      scheduled: z.boolean().describe('Filter by scheduled operations').optional(),
      dateSubmitted: z.string().describe('Filter by submission date').optional(),
      fromTime: z.string().describe('Filter by start time').optional(),
      toTime: z.string().describe('Filter by end time').optional(),
      days: z.string().describe('Number of days to look back').optional(),
      entityId: z.string().describe('Filter by entity ID').optional(),
      entityName: z.string().describe('Filter by entity name').optional(),
      entityType: z.string().describe('Filter by entity type').optional(),
      timeZone: z.string().describe('Time zone for timestamps (default: UTC)').optional(),
      descending: z.boolean().describe('Sort descending').optional(),
      operationId: z.string().describe('Filter by operation ID').optional(),
      timestamp: z.string().describe('Filter by timestamp').optional(),
      limit: z.number().describe('Maximum number of results to return. Sent directly to the NDB API (native filter, not applied after fetching like on other list_* tools).').optional()
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListOperations)
);

server.registerTool(
  'get_operation',
  {
    description: 'Get full details and current status for a single NDB operation (e.g. a provisioning, cloning, or restore task) by ID. Use list_operations with filters instead when looking at more than one operation.',
    inputSchema: {
      operationId: z.string().describe('Operation ID'),
      timeZone: z.string().describe('Time zone for timestamps').default('UTC')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetOperation)
);

server.registerTool(
  'list_alerts',
  {
    description: `Get list of all alerts with advanced filtering options. Returns a reduced set of fields for each alert.

**API-side filters:**
- resolved: Filter by resolution status
- timeInterval: Time interval filter

**Advanced Filtering (MCP server-side):**
- Use valueType/value to filter the result set after mapping. Supports all returned fields, including status, severity, type, entityType, entityId, entityName, dateCreated, resolved, acknowledged, etc.
- Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.
- Multiple filters: combine with comma-separated valueType/value pairs
- Examples:
  - Find unresolved critical alerts: valueType="status,severity,resolved", value="OPEN,CRITICAL,false"
  - Find alerts for a specific entity: valueType="entityId", value="<id>"
  - Find alerts acknowledged by a user: valueType="acknowledgedBy", value="*admin*"
- **Unsure of an exact field name or its value format?** Call this tool once with limit=1 to sample a real record before refining your filter.
`,
    inputSchema: {
      resolved: z.string().describe('Filter by resolution status').optional(),
      timeInterval: z.string().describe('Time interval filter').optional(),
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "status,severity")').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListAlerts)
);

server.registerTool(
  'get_alert',
  {
    description: 'Get full details for a single alert by ID. Use list_alerts with filters instead when looking at more than one alert.',
    inputSchema: {
      alertId: z.string().describe('Alert ID')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetAlert)
);

server.registerTool(
  'update_alert',
  {
    description: `Resolve and/or acknowledge one or more alerts.

    **Key Features:**
    - Applies the same resolved/acknowledged state to every alert ID provided
    - Supports resetting resolved/acknowledged back to their default (unresolved/unacknowledged) state

    **Parameters:**
    - **alertIds** (required): One or more alert IDs to update
    - **resolved** (optional): Mark the alert(s) as resolved. resetResolved is applied automatically when this is provided.
    - **resetResolved** (optional, default: false): Applied automatically when resolved is provided. Only set this manually to reset the resolved state to its default without providing resolved.
    - **acknowledged** (optional): Mark the alert(s) as acknowledged. resetAcknowledged is applied automatically when this is provided.
    - **resetAcknowledged** (optional, default: false): Applied automatically when acknowledged is provided. Only set this manually to reset the acknowledged state to its default without providing acknowledged.

    **Returned Fields:**
    - Full updated alert object(s)

    **Use Cases:**
    - Acknowledge a batch of alerts after triage
    - Resolve an alert once its underlying issue has been fixed
    `,
    inputSchema: {
      alertIds: z.array(z.string()).min(1).describe('One or more alert IDs to update'),
      resolved: z.boolean().describe('Mark the alert(s) as resolved. resetResolved is applied automatically when this is provided.').optional(),
      resetResolved: z.boolean().describe('Applied automatically when resolved is provided. Only set this manually to reset the resolved state to its default without providing resolved.').default(false),
      acknowledged: z.boolean().describe('Mark the alert(s) as acknowledged. resetAcknowledged is applied automatically when this is provided.').optional(),
      resetAcknowledged: z.boolean().describe('Applied automatically when acknowledged is provided. Only set this manually to reset the acknowledged state to its default without providing acknowledged.').default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateAlert)
);

server.registerTool(
  'list_users',
  {
    description: `Get all NDB users. Filtering is done using valueType and value fields, which are used to filter the response sent by the NDB API, for flexible filtering.

    You can filter by any of the following attribute names available in the user object:
    - username: user login, string
    - email: user email, string
    - isExternalAuth: true if user is authenticated on an external directory (Active Directory), boolean
    - passwordExpired: true if password is expired, boolean

    Operators: !value (not), =value (exact match), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.

    Examples:
    - To filter by username: valueType = "username", value = "admin"
    - To filter by isExternalAuth: valueType = "isExternalAuth", value = "true"
    - To filter by username and passwordExpired: valueType = "username,passwordExpired", value = "admin,true"
`,
    inputSchema: {
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "username", "username,isExternalAuth")').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType (e.g. "admin", "admin,true")').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListUsers)
);

server.registerTool(
  'get_user',
  {
    description: 'Get full details for a single NDB user by ID. Use list_users with filters instead when looking at more than one user, or get_current_user for the authenticated user\'s own account.',
    inputSchema: {
      userId: z.string().describe('User ID')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetUser)
);

server.registerTool(
  'list_roles',
  {
    description: `List roles tool: calls /roles endpoint and returns an array of role objects.

    **Returned Information:**
    - id: string
    - name: string
    - description: string
    - dateCreated: string
    - dateModified: string
    - createdBy: string
    - systemRole: boolean
    - internalRole: boolean
    - privileges: string[]

    **Use Case:**
    - Retrieve all roles assigned to users in the system.
    `,
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListRoles)
);

server.registerTool(
  'get_current_user',
  {
    description: `Get the current authenticated NDB user. Returns user details for the account associated with the current authentication context (API token or username/password).

    **Returned fields:**
    - id: User ID
    - username: Login name
    - email: Email address (if available)
    - isExternalAuth: True if authenticated via external directory (e.g., Active Directory)
    - passwordExpired: True if password is expired
    - roles: Array of assigned roles (uuid), should be used with list_roles tools to get the role name

    **Use Cases:**
    - Identify the current user context for audit or troubleshooting
    - Display user information in UI or logs
    - Validate authentication and permissions${identityToolHint}
    `,
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetCurrentUser)
);

///////////////////////////////////
// Storage Consumption & Monitoring (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'get_storage_overview',
  {
    description: `Get complete storage consumption overview across the entire NDB environment.

    Returns aggregated storage metrics for:
    - Time Machines (snapshots and log backups)
    - Databases and Clones
    - Consumption across Clusters and Object stores

    **Use Cases:**
    - Capacity planning and resource forecasting
    - Identify storage consumption trends across the entire NDB
    - Plan for storage expansion
    - Monitor overall data protection footprint

    **Response includes:**
    - Total storage used and available
    - Breakdown by entity type (Time Machines, Databases, Clones)
    - Storage distribution across clusters and object stores
    - Historical trend data for capacity planning

    **API:** GET /storage/overview
    `,
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetStorageOverview)
);

server.registerTool(
  'get_tms_storage_overview',
  {
    description: `Get Time Machine storage consumption overview across clusters and object stores.

    Provides storage metrics for all Time Machines grouped by cluster or top Time Machines by storage consumption.

    **Parameters:**
    - **viewType** (optional): View type for grouping - TOPTMS (top Time Machines) or CLUSTERS (default, group by cluster)

    **Use Cases:**
    - Compare storage consumption across different Time Machines
    - Identify which Time Machines consume the most storage
    - Plan SLA and backup policies based on storage consumption
    - Monitor storage trends for each Time Machine

    **Response includes:**
    - Time Machine name and ID
    - Total snapshots storage consumption
    - Log backup storage consumption
    - Storage distribution by cluster or by top consumers
    - Associated databases count and their protection status

    **API:** GET /storage/tms/overview
    `,
    inputSchema: {
      viewType: z.enum(['TOPTMS', 'CLUSTERS']).describe('View type for grouping storage metrics - TOPTMS for top Time Machines, CLUSTERS (default) for cluster grouping').default('CLUSTERS')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTimeMachineStorageOverview)
);

server.registerTool(
  'get_tms_consumption',
  {
    description: `Get detailed Time Machine storage consumption breakdown for snapshots and log backups.

    Shows storage usage by backup type and cluster/object store distribution.

    **Parameters:**
    - **timeMachineId** (required): The Time Machine ID (get from list_time_machines)

    **Use Cases:**
    - Analyze snapshot vs log backup storage usage
    - Identify cost optimization opportunities
    - Plan backup retention policies
    - Monitor storage growth patterns

    **Response includes:**
    - Snapshot storage consumption and count
    - Log backup storage consumption and count
    - Storage distribution across clusters
    - Object store usage (if configured)
    - Retention and expiration details

    **API:** GET /storage/tms/{timeMachineId}/consumption
    `,
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTimeMachineConsumption)
);

server.registerTool(
  'get_tms_storage_trend',
  {
    description: `Get historical and forecasted storage trend for a Time Machine on a specific cluster.

    Provides trend analysis for capacity planning and growth forecasting.

    **Parameters:**
    - **timeMachineId** (required): The Time Machine ID
    - **clusterId** (required): The cluster ID hosting the Time Machine
    - **trendEntity** (optional): Metric type - SNAPSHOT (default) or LOG_BACKUP
    - **limitDays** (optional): Number of days for historical data (default: 30, min: 15 for future forecasts)

    **Use Cases:**
    - Forecast storage capacity needs
    - Identify rapid storage growth
    - Plan storage expansion timeline
    - Compare snapshot vs log backup growth rates

    **Response includes:**
    - Historical storage usage data points (30 days default)
    - Future trend forecast (if limit >= 15 days)
    - Growth rate and trajectory
    - Projected storage needs
    - Anomalies and spikes in consumption

    **API:** GET /storage/tms/{tmId}/clusters/{clusterId}/trend
    `,
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine'),
      clusterId: z.string().describe('The ID of the cluster'),
      trendEntity: z.enum(['SNAPSHOT', 'LOG_BACKUP']).describe('Entity type to trend (SNAPSHOT or LOG_BACKUP)').default('SNAPSHOT'),
      limitDays: z.number().describe('Number of days for historical data (minimum 15 for future trends)').default(30)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTimeMachineStorageTrend)
);

server.registerTool(
  'get_cluster_storage_trend',
  {
    description: `Get historical and forecasted storage trend for all Time Machines on a cluster.

    Provides cluster-wide storage trend analysis for capacity planning.

    **Parameters:**
    - **clusterId** (required): The cluster ID
    - **limitDays** (optional): Number of days for historical data (default: 30, min: 15 for future forecasts)

    **Use Cases:**
    - Monitor cluster-wide storage consumption trends
    - Plan storage expansion for entire cluster
    - Identify which clusters have highest storage growth
    - Forecast when cluster storage will be full

    **Response includes:**
    - Historical storage usage for all Time Machines on cluster
    - Aggregated storage trend
    - Future projection and growth rate
    - Breakdown by Time Machine (optional)
    - Peak and average consumption metrics

    **API:** GET /storage/clusters/{clusterId}/trend
    `,
    inputSchema: {
      clusterId: z.string().describe('The ID of the cluster'),
      limitDays: z.number().describe('Number of days for historical data (minimum 15 for future trends)').default(30)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetClusterStorageTrend)
);

server.registerTool(
  'get_source_storage_trend',
  {
    description: `Get historical and forecasted storage trend for a specific source (database).

    Provides per-database storage growth analysis.

    **Parameters:**
    - **sourceId** (required): The source (database) ID
    - **limitDays** (optional): Number of days for historical data (default: 30, min: 15 for future trends)

    **Use Cases:**
    - Monitor individual database storage growth
    - Identify databases with rapid growth
    - Plan backup strategies per database
    - Chargeback analysis by database
    - Identify candidates for archival or cleanup

    **Response includes:**
    - Historical storage usage (snapshots and log backups)
    - Growth trend and rate
    - Future capacity forecast
    - Peak usage metrics
    - Cleanup recommendations (if available)

    **API:** GET /storage/sources/{sourceId}/trend
    `,
    inputSchema: {
      sourceId: z.string().describe('The ID of the source (database)'),
      limitDays: z.number().describe('Number of days for historical data (minimum 15 for future trends)').default(30)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetSourceStorageTrend)
);

server.registerTool(
  'get_clone_storage_trend',
  {
    description: `Get historical and forecasted storage trend for a specific clone.

    Provides clone-specific storage growth analysis for lifecycle management.

    **Parameters:**
    - **cloneId** (required): The clone ID
    - **limitDays** (optional): Number of days for historical data (default: 30, min: 15 for future trends)

    **Use Cases:**
    - Track clone storage consumption over time
    - Identify expired/unused clones consuming storage
    - Plan clone refresh or deletion
    - Monitor short-lived vs persistent clones
    - Cost allocation for temporary test environments

    **Response includes:**
    - Clone storage usage history
    - Current storage size
    - Growth since clone creation
    - Estimated lifecycle storage costs
    - Recommendations for cleanup or refresh

    **API:** GET /storage/clones/{cloneId}/trend
    `,
    inputSchema: {
      cloneId: z.string().describe('The ID of the clone'),
      limitDays: z.number().describe('Number of days for historical data (minimum 15 for future trends)').default(30)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetCloneStorageTrend)
);

///////////////////////////////////
// Time Machine Management (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_time_machines',
  {
    description: `Get list of all time machines. Returns a summarized list of time machines with key fields only.

**Returned fields:**
- id, name, description, databaseId, logDriveId, type, status, slaId, scheduleId, ownerId, dateCreated, dateModified, properties (array of {ref_id, name, value, secure, description}), zeroSla, slaSet, continuousRecoveryEnabled, snapshotableState

**Advanced Filtering:**
- Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers, dotted versions, and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.
- Multiple filters: combine with comma-separated valueType/value pairs (e.g. valueType="status,type", value="READY,CONTINUOUS")
- You can filter on the number of elements in an array property by using the property name (e.g. valueType="properties", value=">1" for time machines with more than one property)
- properties.<name> looks up a property by its exact name (case-insensitive) and filters on its value — it is not a wildcard search over property names. Common property name in this environment: CLONE_COUNT. If unsure which property names exist, sample first (see below).
- tags.<tagName>: filter on the value of a tag assigned to the time machine
- Examples:
  - Find all time machines in READY status: valueType="status", value="READY"
  - Find time machines with more than one property: valueType="properties", value=">1"
  - Find time machines with more than one clone: valueType="properties.CLONE_COUNT", value=">1"
  - Find time machines not in CONTINUOUS type: valueType="type", value="!CONTINUOUS"
  - Find time machines created after 2024-01-01: valueType="dateCreated", value=">2024-01-01"
- **Unsure of an exact property name or its value format?** Call this tool once with limit=1 to sample a real record's properties array before refining your filter.

**Performance Note:** Always use specific filters to reduce result set size in large environments.
`,
    inputSchema: {
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "status", "type", "properties.name")').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType. Use operators: !value (not), >value/<value (comparison), *value* (contains).').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListTimeMachines)
);

server.registerTool(
  'get_time_machine',
  {
    description: 'Get full details for a single time machine, identified by ID or name. Use list_time_machines with filters instead when looking at more than one.',
    inputSchema: {
      timeMachineId: z.string().describe('Time machine ID or name'),
      valueType: z.enum(['id', 'name']).describe('Type of identifier').default('id'),
      detailed: z.boolean().describe('Load entities with entire details').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTimeMachine)
);

server.registerTool(
  'get_time_machine_capability',
  {
    description: 'Get the recovery capability window of a time machine: the range of points in time (and, optionally, health information) a database can currently be restored to. Use before calling restore_database to confirm a target timestamp is reachable.',
    inputSchema: {
      timeMachineId: z.string().describe('Time machine ID'),
      timeZone: z.string().describe('Time zone for timestamps').default('UTC'),
      loadHealth: z.boolean().describe('Include health information').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTimeMachineCapability)
);

server.registerTool(
  'pause_time_machine',
  {
    description: 'Pause a time machine. When paused, no new snapshots nor log catchup will be taken until it is resumed.',
    inputSchema: {
      timeMachineId: z.string().describe('Time machine ID'),
      forced: z.boolean().describe('Force pause operation').default(false),
      reason: z.string().describe('Reason for pausing').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handlePauseTimeMachine)
);

server.registerTool(
  'resume_time_machine',
  {
    description: 'Resume a paused time machine. When resumed, snapshots and log catchup will continue as per the defined schedule and SLA.',
    inputSchema: {
      timeMachineId: z.string().describe('Time machine ID'),
      resetCapability: z.boolean().describe('Reset capability after resume').default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleResumeTimeMachine)
);

server.registerTool(
  'trigger_log_catchup',
  {
    description: `Trigger an on-demand log catchup for a time machine, pulling the latest transaction logs from the source database ahead of the regular schedule.

    **Key Features:**
    - Ensures the most recent transaction logs are captured before a point-in-time restore, snapshot, or clone from the latest available point
    - Each call starts a new, independent operation — repeated calls are not idempotent

    **Use Cases:**
    - Guarantee the latest logs are protected right before creating a clone with latestSnapshot=true or a PITR restore
    - Force a log catchup for troubleshooting when scheduled catchups appear delayed
    `,
    inputSchema: {
      timeMachineId: z.string().describe('Time machine ID'),
      forRestore: z.boolean().describe('Whether this catchup is being performed as part of a restore workflow').default(false),
      actionArguments: z.array(z.object({
        name: z.string().optional(),
        value: z.union([z.string(), z.number(), z.boolean()]).optional()
      })).describe('Additional engine-specific arguments. Defaults to the standard switch_log action when omitted.').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleTriggerLogCatchup)
);

// update_time_machine is one of the 5 tools whose handler runs its own strict Zod validation
// (UpdateTimeMachineRequestSchema.safeParse) and returns a structured {status:'validation_error',
// errors} response instead of failing outright. Per the agreed hybrid rule, its wire-level schema
// stays fully permissive so McpServer never rejects a partial/invalid call before the handler's
// own diagnostic path runs. Field shapes mirror UpdateTimeMachineRequestSchema (schemas.ts) for
// good LLM guidance, but nothing here is required or format-enforced.
server.registerTool(
  'update_time_machine',
  {
    description: `Update a Time Machine's name, description, SLA, schedule, or tags. Supports resetting specific fields to their default values.

    **Instructions**
    - Provide the timeMachineId of the Time Machine to update.
    - You can change any of these four fields: name, description, SLA, schedule, or tags.
    - To change name or description, also set the corresponding reset<FieldName> parameter to true (e.g., resetName, resetDescription). SLA and schedule are applied automatically when slaId/schedule are provided — no reset flag needed.
    - If the Time Machine's current SLA is NONE, also provide a schedule: no schedule exists yet in that state, so the API needs one to start taking automated snapshots/logs under the new SLA.
    - Changing SLA will trigger an operation, changing other settings will be done immediately.
    - Changing SLA's data-loss risk is directional:
      - NONE -> an active SLA (e.g. BRASS, GOLD): safe. Existing manual snapshots are kept, and the Time Machine starts taking automated snapshots/logs per the new SLA.
      - Active SLA -> NONE: triggers an immediate curation that deletes the automated snapshots and transaction logs accumulated under the previous SLA (there is no longer a retention policy to keep them). Manual snapshots are NOT affected, since their lifetime is managed manually, not by the SLA's retention policy.
      - Warn the user about potential data loss only for the active-SLA -> NONE direction.

    `,
    inputSchema: {
      timemachine_id: z.string().describe('The ID of the Time Machine to update').optional(),
      name: z.string().describe('New name for the Time Machine').optional(),
      description: z.string().describe('New description for the Time Machine').optional(),
      slaId: z.string().describe('New SLA ID. Triggers an operation. Only destructive when moving from an active SLA to NONE (deletes automated snapshots/logs, not manual ones) — see tool description for the full directional behavior.').optional(),
      schedule: z.object({
        snapshotTimeOfDay: z.object({ hours: z.number().optional(), minutes: z.number().optional(), seconds: z.number().optional() }).optional(),
        continuousSchedule: z.object({ enabled: z.boolean().optional(), logBackupInterval: z.number().optional(), snapshotsPerDay: z.number().optional() }).optional(),
        weeklySchedule: z.object({ enabled: z.boolean().optional(), dayOfWeek: z.string().optional() }).optional(),
        monthlySchedule: z.object({ enabled: z.boolean().optional(), dayOfMonth: z.number().optional() }).optional(),
        quartelySchedule: z.object({ enabled: z.boolean().optional(), startMonth: z.string().optional(), dayOfMonth: z.number().optional() }).optional(),
        yearlySchedule: z.object({ enabled: z.boolean().describe('Defaults to true if omitted (workaround for an NDB bug where an all-disabled schedule breaks restores; harmless when the SLA has no yearly retention). Set explicitly to override.').optional(), month: z.string().optional(), dayOfMonth: z.number().optional() }).optional()
      }).describe('New backup schedule. Required when changing the SLA away from NONE, since no schedule exists yet in that state.').optional(),
      tags: z.array(z.object({ tagId: z.string().optional(), value: z.string().optional() })).describe('New tags').optional(),
      scheduleId: z.string().optional(),
      resetName: z.boolean().describe('Reset name to its default value').optional(),
      resetDescription: z.boolean().describe('Reset description to its default value').optional(),
      resetSla: z.boolean().describe('Applied automatically when slaId is provided. Only set this manually to reset the SLA to its default without providing a new slaId.').optional(),
      resetSchedule: z.boolean().describe('Applied automatically when schedule is provided. Only set this manually to reset the schedule to its default without providing a new schedule.').optional()
    },
    // destructiveHint stays true: the tool-level hint is coarse-grained and can't express that only
    // the active-SLA -> NONE direction actually deletes data (see description for the full picture).
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateTimeMachine)
);

server.registerTool(
  'add_authorized_server',
  {
    description: `Add authorized database servers to a Time Machine. This allows the servers to be used for hosting clones created by the Time Machine.

    **Requirements:**
    - The database servers must be of the same type as the Time Machine's database (e.g., PostgreSQL, Oracle).
    - The database engine version on the servers must be compatible with the Time Machine's database version.
    - The database servers must be on the same Nutanix cluster as the Time Machine, unless the Time Machine has been granted access to another cluster.
    - The database servers must be in READY status.
    - The database servers must not already be authorized for the Time Machine.

    **Parameters:**
    - **timeMachineId**: The ID of the Time Machine.
    - **dbserverIds**: An array of database server IDs to authorize.

    **Example:**
    {
      "timeMachineId": "123e4567-e89b-12d3-a456-426614174000",
      "dbserverIds": ["ac1b1206-7e02-4bc0-b93d-8939d3ae4f8d", "6c171206-ae92-4b1a-113d-a1b9d3ae4123"]
    }
    `,
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine.'),
      dbserverIds: z.array(z.string()).min(1).describe('An array of database server IDs to authorize.')
    },
    // idempotentHint unconfirmed: behavior of a second call with the same dbserverIds was not verified against a live NDB instance.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleAddAuthorizedServer)
);

server.registerTool(
  'get_authorized_server',
  {
    description: `Retrieve a list of all database servers currently authorized for a given Time Machine. These servers can be used to host clones created by the Time Machine.

    **Parameters:**
    - **timeMachineId**: The ID of the Time Machine.
    - **usable**: Whether to include only usable servers (default: false).

    **Example:**
    {
      "timeMachineId": "123e4567-e89b-12d3-a456-426614174000",
      "usable": true
    }
    `,
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine.'),
      usable: z.boolean().describe('Whether to include only usable servers (default: false).').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetAuthorizedServer)
);

server.registerTool(
  'get_time_machine_access',
  {
    description: 'List all Nutanix clusters that have access to a specific Time Machine, alongside their SLA policies.',
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine.')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTimeMachineAccess)
);

server.registerTool(
  'grant_time_machine_access',
  {
    description: `
    Grant access to a time machine to another Nutanix cluster, using a specified SLA policy for that cluster. That SLA can't be higher than the SLA of the source time machine.
    For instance, if the source time machine has a Bronze SLA, you can't use Silver or Gold for the target cluster.
    If slaId is not provided, suggest using the same SLA as the source time machine.
    `,
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine.'),
      nxClusterId: z.string().describe('The ID of the target Nutanix cluster.'),
      slaId: z.string().describe('SLA policy ID for the target cluster. If not provided, the same SLA as the source will be used.')
    },
    // idempotentHint unconfirmed: behavior of a second call granting the same cluster access was not verified against a live NDB instance.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGrantTimeMachineAccess)
);

server.registerTool(
  'get_tms_health_summary',
  {
    description: `Get an overview of the Data Protection status across all Time Machines.

    Retrieves a summary of protected and unprotected databases managed by NDB. This includes details on how many protected databases are in a critical state due to failed scheduled backups.

    **Use Cases:**
    - Monitor overall data protection status
    - Identify protected vs unprotected databases
    - Identify critical Time Machines with failed backups
    - Dashboard reporting of backup health

    **Response includes:**
    - Total number of protected databases
    - Total number of unprotected databases
    - Count of databases in critical state (failed scheduled backups)
    - Overall protection status summary

    **API:** GET /tms/health/summary
    `,
    inputSchema: {},
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetTmsHealthSummary)
);

server.registerTool(
  'get_backup_health',
  {
    description: `Get synthetic backup health information for a specific Time Machine across all clusters.

    Provides a comprehensive view of the backup health status for a Time Machine, including health metrics for each cluster where the Time Machine is available.

    **Parameters:**
    - **timeMachineId** (required): The ID of the Time Machine to check backup health for

    **Use Cases:**
    - Monitor backup health for a specific Time Machine
    - Check backup status across clusters for a Time Machine
    - Identify Time Machines with backup issues per cluster
    - Verify data protection status before critical operations

    **Response includes:**
    - Overall Time Machine backup health status
    - Per-cluster backup health information
    - Last backup timestamp and status for each cluster
    - Any health alerts or warnings

    **API:** GET /tms/{timeMachineId}/backup-health
    `,
    inputSchema: {
      timeMachineId: z.string().describe('The ID of the Time Machine to get backup health information for')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetBackupHealth)
);

///////////////////////////////////
// Snapshot Management (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_snapshots',
  {
    description: `Get a list of snapshots, optionally filtered by database, time machine, type, or status. Use get_snapshot for full details on a single snapshot.

    **Filtering:** valueType/value accepts a comma-separated list of fields, mixing two kinds of filters transparently — you don't need to pick one:
    - **Native API filters** (sent to NDB directly, kebab-case): type, status, protection-domain-id, database-node, snapshot-id, time-machine, latest
    - **Local filters** (applied after fetching, camelCase, support the full operator set): id, name, description, ownerId, dateCreated, dateModified, queryCount, snapshotId, snapshotUuid, protectionDomainId, timeMachineId, databaseNodeId, appInfoVersion, snapshotTimeStamp, snapshotSize, fromTimeStamp, toTimeStamp, tags.<tagName>
    - Operators (local filters only): !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.
    - Example: snapshots created after a date, in a given time machine: valueType="time-machine,dateCreated", value="<timeMachineId>,>2025-06-01"
    - **Unsure of an exact field name or its value format?** Call this tool once with limit=1 to sample a real record before refining your filter.
    `,
    inputSchema: {
      valueType: z.string().describe('Comma-separated list of attribute names to filter on. See tool description for the full list of native and local filter keys (e.g. "status", "time-machine,dateCreated").').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType. Local filters support operators: !value, =value, >value/<value/>=value/<=value, *value*.').optional(),
      databaseIds: z.string().describe('Comma-separated database IDs').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListSnapshots)
);

server.registerTool(
  'get_snapshot',
  {
    description: 'Get full details for a single snapshot by ID. Use list_snapshots with filters instead when looking at more than one.',
    inputSchema: {
      snapshotId: z.string().describe('Snapshot ID'),
      timeZone: z.string().describe('Time zone for timestamps').default('UTC')
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetSnapshot)
);

server.registerTool(
  'take_snapshot',
  {
    description: 'Trigger an on-demand snapshot of a time machine outside its regular schedule. Each call creates a new, independent snapshot — repeated calls are not idempotent.',
    inputSchema: {
      timeMachineId: z.string().describe('Time machine ID'),
      name: z.string().describe('Snapshot name').optional(),
      expireInDays: z.number().describe('Snapshot expiry in days').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleTakeSnapshot)
);

server.registerTool(
  'delete_snapshot',
  {
    description: `Delete a snapshot.

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually delete the snapshot`,
    inputSchema: {
      snapshotId: z.string().describe('Snapshot ID'),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually delete the snapshot.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleDeleteSnapshot)
);

server.registerTool(
  'replicate_snapshot',
  {
    description: 'Replicate a snapshot to one or more Nutanix clusters for distributed data protection and disaster recovery',
    inputSchema: {
      timeMachineId: z.string().describe('Time Machine ID containing the snapshot'),
      snapshotId: z.string().describe('Snapshot ID to replicate'),
      nxClusterIds: z.array(z.string()).describe('Array of Nutanix cluster IDs where snapshot should be replicated')
    },
    // idempotentHint unconfirmed: behavior of a second call replicating the same snapshot was not verified against a live NDB instance.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleReplicateSnapshot)
);

///////////////////////////////////
// Database Server Management (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_dbservers',
  {
    description: `Get all database servers. loadDatabases and loadClones independently control two separate, non-overlapping result fields: loadDatabases=true populates a "databases" array with the original (non-clone) databases hosted on each server; loadClones=true populates a separate "clones" array with the clone databases hosted on each server. Neither implies the other, and they are never merged — a server can host both, either, or neither.

    **If the request is ambiguous about scope (originals only, clones only, or both — e.g. "databases on this cluster", "what's running on this server") and it matters for the answer, ask the user to confirm before querying with only one of loadDatabases/loadClones true.** Defaulting silently to originals-only (or clones-only) can produce an incomplete answer the user has no way to notice.

    Filtering is done using valueType and value fields, which are used to filter the response sent by the NDB API, for flexible filtering.

    **Available Filters (valueType/value pairs):**
    - **name**: name of the dbserver VM
    - **description**: description of the dbserver
    - **ipAddresses**: array of IP addresses (partial match supported)
    - **fqdns**: array of FQDNs (partial match supported)
    - **status**: Operational status (UP=DbServer VM is up and running, DOWN=DbServer VM is down, PROVISIONING=in progress, FAILED=error state)
    - **nxClusterId**: Nutanix cluster ID
    - **databaseType**: type of the database engine (postgres_database, oracle_database, etc.)
    - **dbserverClusterId**: ID of the logical cluster
    - **databases**: number of original databases (requires loadDatabases=true; use valueType = "databases" and value = ">0" for dbservers with at least one)
    - **databases.<property>**: filter on a property of at least one original database (e.g. databases.status, etc.). Requires loadDatabases=true. Does NOT include clones — use clones.<property> for those. The nested entries do NOT include their engine/software properties (no version here) — use properties.<name> below for the dbserver's own engine version.
    - **clones**: number of clones (requires loadClones=true; same operators as databases above)
    - **clones.<property>**: filter on a property of at least one clone (e.g. clones.status). Requires loadClones=true.
    - **properties.<name>**: filter on one of the dbserver's own name/value properties, e.g. properties.application_version for the database engine version (e.g. "15.6" for PostgreSQL), properties.os_version, properties.software_home. Unlike databases.status above, this is always populated regardless of loadDatabases/loadClones.
    - **tags.<tagName>**: filter on the value of a tag assigned to the dbserver

    Examples:
    - To filter by dbserver engine type: valueType = "type", value = "postgres_database"
    - To filter by status not READY: valueType = "status", value = "!READY"
    - To filter by name containing 'prod': valueType = "name", value = "*prod*"
    - To get dbservers with at least one original database: valueType = "databases", value = ">0" (with loadDatabases=true)
    - To get dbservers with exactly one original database: valueType = "databases", value = "=1" (with loadDatabases=true)
    - To get dbservers with at least one original database in status READY: valueType = "databases.status", value = "READY" (with loadDatabases=true)
    - To get dbservers hosting at least one clone: valueType = "clones", value = ">0" (with loadClones=true)
    - To find PostgreSQL dbservers running engine version 15 or higher: valueType = "databaseType,properties.application_version", value = "postgres_database,>=15" (properties is always populated, no load flag needed)

    Hints:
    - You can combine any number of attributes in valueType and value to filter the results. Always try to use the most specific attributes first to reduce the result set.
    - Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers, dotted versions like 15.10, and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value, e.g. value="UP|DOWN&!PROVISIONING".
    - Set loadDatabases and/or loadClones to false to avoid loading and returning the corresponding array in the result — the flag you don't set stays absent from the response entirely, it does not default to an empty array with a different meaning.
    - Use list_dbservers with loadDatabases (and/or loadClones) set to true if the request asks for databases or clones on a specific cluster. list_databases does not provide information about the dbserver, only the (original, non-clone) databases themselves — use list_clones for clones.
    - Once you have databases scoped to a cluster/dbserver this way, do not also call list_databases for the same request "to be safe" — it has no cluster filtering and would just return a subset of the same databases without the scoping context you already have. The nested database entries here lack databaseStatus, eraCreated, placeholder and per-database detailed properties (engine version is already available at the dbserver level via properties.application_version, not per database) — only fall back to list_databases if the request specifically needs one of those missing fields, and then filter it down to the already-known database IDs rather than re-fetching everything.
    - For advanced filtering on nested entries, use valueType like "databases.status" or "clones.status" and the corresponding value.
    - ** Always use available filters ** to reduce the result set, as the NDB API can return a large number of databases, especially in large environments. This will help you find the specific database you are looking for quickly.
    - You can combine multiple filters in the same query to narrow down the results, such as filtering by type and status at the same time.
    - **Unsure of an exact property name or its value format (e.g. which engine version string to expect)?** Call this tool once with limit=1 and a filter like databaseType to sample a real dbserver's properties array before refining your filter, rather than guessing a field name.


    `,
    inputSchema: {
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "type", "type,status")').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType (e.g. "postgres_engine", "postgres_engine,!READY")').optional(),
      loadDatabases: z.boolean().describe('Populate a "databases" field with the original (non-clone) databases hosted on each server. Independent of loadClones — set both to true to get both.').default(false),
      loadClones: z.boolean().describe('Populate a "clones" field with the clone databases hosted on each server. Independent of loadDatabases — set both to true to get both.').default(false),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListDbservers)
);

server.registerTool(
  'get_dbserver',
  {
    description: 'Get full details for a single database server, identified by ID, IP, name, FQDN, or cluster identifier. Use list_dbservers with filters instead when looking at more than one server. loadDatabases and loadClones are independent: they populate separate "databases" (originals) and "clones" fields, never merged — a server can host both, either, or neither. If the request is ambiguous about scope (originals only, clones only, or both) and it matters for the answer, ask the user before defaulting to one.',
    inputSchema: {
      dbserverId: z.string().describe('Database server ID or other identifier'),
      valueType: z.enum(['id', 'ip', 'name', 'vm-cluster-name', 'vm-cluster-uuid', 'dbserver-cluster-id', 'nx-cluster-id', 'fqdn']).describe('Type of identifier').default('id'),
      loadDatabases: z.boolean().describe('Populate a "databases" field with the original (non-clone) databases hosted on this server. Independent of loadClones.').default(false),
      loadClones: z.boolean().describe('Populate a "clones" field with the clone databases hosted on this server. Independent of loadDatabases.').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetDbserver)
);

// create_dbserver is one of the 5 tools whose handler runs its own strict Zod validation
// (validateAndCollectMissingParams / CreateDbserverRequestSchema.safeParse) and returns a
// structured {status:'validation_required'|'validation_error', ...} response instead of failing
// outright — it also fetches the engine type dynamically from timeMachineId/softwareProfileId
// before knowing what's required. Per the agreed hybrid rule, its wire-level schema stays fully
// permissive (mirrors CreateDbserverRequestSchema's field shapes for LLM guidance, enforces
// nothing, including `name` which tools.ts previously advertised as required but never enforced)
// so McpServer never intercepts a partial/invalid call before the handler's own diagnostic path
// runs.
server.registerTool(
  'create_dbserver',
  {
    description: `Create a new database server VM on a Nutanix cluster, without the database with intelligent parameter validation and guided configuration.
    This tool provisions a VM with the specified configurations, including compute, network, and software profiles.
    It can then be used to host one or more databases, as a provisioning or clone target

    **Key Features:**
    - Advanced parameter validation system providing:
        - Core configuration validation (name, cluster, etc.)
        - Infrastructure parameter validation (profiles, resources)
        - Engine-specific parameter validation with requirements
        - Detailed validation feedback for each parameter type
    - Support for both standalone and clustered deployments (for supported engines, e.g. Oracle RAC, and SQL Server Always On or FCI. It is not possible to deploy PostgreSQL clusters with this tool, use provision_database instead)

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - Set to false ONLY after user has explicitly approved ALL parameters
    - Forces a pause for user confirmation when true
    - Prevents accidental server creation without review
    - Must be explicitly set to false to proceed with creation

    **Hints**
    - Provide only essential parameters like name, software profile or time machine - other parameters will be suggested
    - Either a Software Profile or a Time Machine should be provided to create the DB VM.
    - Only create_dbserver tool allows to create a DB VM from a Time Machine.

    **Test mode:** Set testMode=true to return the payload that would be sent to the API without creating anything — useful for previewing a request.
    `,
    inputSchema: {
      databaseType: z.enum(['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database', 'saphana_database']).optional(),
      name: z.string().optional(),
      nxClusterId: z.string().optional(),
      softwareProfileId: z.string().optional(),
      softwareProfileVersionId: z.string().optional(),
      timeMachineId: z.string().optional(),
      snapshotId: z.string().optional(),
      latestSnapshot: z.boolean().optional(),
      computeProfileId: z.string().optional(),
      networkProfileId: z.string().optional(),
      newDbServerTimeZone: z.string().optional(),
      actionArguments: z.array(z.object({
        name: z.string().optional(),
        value: z.union([z.string(), z.number(), z.boolean()]).optional()
      })).optional(),
      requiresUserValidation: z.boolean().optional(),
      testMode: z.boolean().describe("Return the payload that would be sent to the API without creating anything, for previewing a request.").optional()
    },
    // readOnlyHint reflects the worst case: until requiresUserValidation is set to false, this tool only performs GET reads and returns suggestions.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleCreateDbserver)
);

server.registerTool(
  'register_dbserver',
  {
    description: 'Register an existing (brownfield) database server VM with NDB so it can be used as a provisioning or clone target. The VM itself is left untouched; only NDB management metadata is created. Use create_dbserver instead to provision a brand new VM.',
    inputSchema: {
      vmIp: z.string().describe('IP address of the database server VM'),
      nxClusterUuid: z.string().describe('Nutanix cluster UUID'),
      databaseType: z.enum(['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database']),
      username: z.string().describe('Username for VM access'),
      password: z.string().describe('Password for VM access'),
      actionArguments: z.array(z.object({
        name: z.string().optional(),
        value: z.string().optional()
      })).describe('Additional configuration arguments').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleRegisterDbserver)
);

server.registerTool(
  'update_dbserver',
  {
    description: `Update database server description or tags with precise control over which fields are updated.

    **Key Features:**
    - Update database server description and/or tags

    **Parameters:**
    - **dbserverId** (required): Database server ID
    - **description** (optional): New database server description
    - **tags** (optional): Array of tags with tagId and value properties

    **Returned Fields:**
    - Full updated database server object with all properties

    **Use Cases:**
    - Update database server description to reflect current purpose
    - Add or modify tags for better organization

    **Important Notes:**
    - Tags array replaces the existing tag list entirely (full PUT, no merge) — include every tag that should remain assigned, not just the ones being added or changed
    - Tags must exist in NDB before they can be assigned to database servers
    `,
    inputSchema: {
      dbserverId: z.string().describe('Database server ID'),
      description: z.string().describe('New database server description').optional(),
      tags: z.array(z.object({
        tagId: z.string().describe('Tag ID'),
        value: z.string().describe('Tag value')
      })).describe('Database server tags — replaces the existing tag list entirely').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateDbserver)
);

server.registerTool(
  'update_dbserver_credentials',
  {
    description: `Update the OS-level access credentials (password and/or SSH keys) NDB uses to connect to a database server VM.

    **Key Features:**
    - Rotate the VM username/password NDB uses for agent operations
    - Rotate the SSH key pair NDB uses for agent operations
    - Any combination of fields can be provided; only the fields you send are updated

    **Parameters:**
    - **dbserverId** (required): Database server ID
    - **username** (optional): New OS username
    - **password** (optional): New OS password
    - **sshPrivateKey** (optional): New SSH private key
    - **sshPublicKey** (optional): New SSH public key

    **Returned Fields:**
    - This is an asynchronous NDB operation — use get_operation with the returned operationId to track completion

    **Important Notes:**
    - Wrong or stale credentials can lock NDB out of managing this database server going forward — double-check the new values before applying
    - This call returns an NDB operation, not the updated dbserver object

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing (secrets are not echoed back)
    - Must be explicitly set to false, after user confirmation, to actually update the credentials
    `,
    inputSchema: {
      dbserverId: z.string().describe('Database server ID'),
      username: z.string().describe('New OS username for VM access').optional(),
      password: z.string().describe('New OS password for VM access').optional(),
      sshPrivateKey: z.string().describe('New SSH private key for VM access').optional(),
      sshPublicKey: z.string().describe('New SSH public key for VM access').optional(),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually update the credentials.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateDbserverCredentials)
);

server.registerTool(
  'scale_dbserver',
  {
    description: `Vertically scale a database server (scale up or down) by applying a Compute Profile.

    **Key Features:**
    - Scale up or down using an existing Compute Profile — use list_profiles with type=Compute to find candidate profile IDs
    - Returns an asynchronous NDB operation; the resize is not immediate

    **Parameters:**
    - **dbserverId** (required): Database server ID
    - **targetComputeProfileId** (required): ID of the Compute Profile to apply

    **Returned Fields:**
    - This is an asynchronous NDB operation — use get_operation with the returned operationId to track completion

    **Important Notes:**
    - Depending on the database engine, applying the new compute profile may involve a VM reboot / brief downtime
    - Creating a new Compute Profile first (via NDB UI or profile management) is required if no existing profile matches the target sizing

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually scale the database server
    `,
    inputSchema: {
      dbserverId: z.string().describe('Database server ID'),
      targetComputeProfileId: z.string().describe('ID of the Compute Profile to apply'),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually scale the database server.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleScaleDbserver)
);

server.registerTool(
  'delete_dbserver',
  {
    description: `Deregister a database server from NDB, either by unregistering it (metadata only, VM untouched) or by physically deleting the VM and its storage. delete and remove are mutually exclusive.

    **Parameters:**
    - delete: If true, physically deletes the dbserver VM and its associated storage from the infrastructure. Mutually exclusive with remove.
    - remove: If true, unregisters the dbserver from NDB only (removes NDB metadata/management); the VM itself is left running untouched. Mutually exclusive with delete.

    **Behavior:**
    - Always sets softRemove to false (no soft removal).
    - Always sets deleteVgs and deleteVmSnapshots to true.

    **API:** DELETE /dbservers/{dbserverId}

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually deregister the dbserver`,
    // Not a z.object().superRefine() here: this SDK version's normalizeObjectSchema only
    // recognizes plain ZodObject for inputSchema, so a ZodEffects wrapper (what .superRefine()
    // produces) silently blanks the advertised JSON schema in tools/list (falls back to
    // EMPTY_OBJECT_JSON_SCHEMA) even though runtime validation itself still works. Upstream bug:
    // https://github.com/modelcontextprotocol/typescript-sdk/issues/2145 (open as of SDK 1.29.0).
    // The delete/remove mutual-exclusivity check stays in handleDeleteDbserver, unchanged; once
    // the SDK issue is fixed, it could move into the schema instead.
    inputSchema: {
      dbserverId: z.string().describe('ID of the Database Server to deregister.'),
      delete: z.boolean().describe('If true, physically deletes the dbserver VM and its associated storage from the infrastructure. Mutually exclusive with remove.').default(false),
      remove: z.boolean().describe('If true, unregisters the dbserver from NDB only; the VM is left running untouched. Mutually exclusive with delete.').default(false),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually deregister the dbserver.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleDeleteDbserver)
);

///////////////////////////////////
// Database Server Cluster Tools
///////////////////////////////////
server.registerTool(
  'list_dbserver_clusters',
  {
    description: `Discover and inspect Database Server Clusters (DPCs) — clusters of DB Server VMs such as Oracle RAC, SQL Server Always On, or MongoDB sharded/replica sets. Distinct from list_dbservers (individual VMs) and list_clusters/get_cluster (physical Nutanix clusters, identified by nxClusterId).

    This tool is the typical entry point before add_dbserver_cluster_nodes / remove_dbserver_cluster_nodes: use it to resolve the dbserverClusterId those tools require, and to inspect the cluster's current member nodes and status.

    **Key Features:**
    - Three modes depending on the parameters provided:
      1. **By ID** (dbserverClusterId set): direct GET of a single cluster — the most efficient mode when the ID is already known.
      2. **By name** (name set, dbserverClusterId not set): fetches the full cluster list and filters client-side on an exact, case-insensitive match of \`name\` (no wildcards — there is no dedicated by-name endpoint for clusters, unlike get_cluster_by_name for physical clusters). Returns every match rather than assuming uniqueness, or an empty array if none match.
      3. **Full list** (neither set): fetches all clusters, then applies valueType/value filtering and limit/offset pagination.
    - Unlike list_dbservers, the underlying NDB API (GET /dpcs) does not support server-side filtering beyond an internal ID lookup — valueType/value filtering here is applied client-side, after the full list is fetched from NDB. This is fine given the low expected volume of Database Server Clusters in a typical environment (unlike individual VMs, which can be numerous).
    - The response is the NDB payload with only \`tags\`/\`properties\` normalized to their reduced {name/tagName, value} shape — every other field the API returns (status, databaseType, platformType, dbservers[], dbserverLogicalClusters[], etc.) is passed through unmodified, so valueType/value can filter on any of them, not just the explicitly named parameters below.

    **Parameters:**
    - **dbserverClusterId** (optional): Exact cluster ID. If set, mode 1 (by ID) applies and name/valueType/value/limit/offset are ignored.
    - **name** (optional, ignored if dbserverClusterId is set): Exact cluster name, case-insensitive. Mode 2 (by name) applies.
    - **loadDatabases** / **loadClones** / **loadMetrics** / **detailed** / **anyStatus** (optional booleans): map to the NDB API's load-databases/load-clones/load-metrics/detailed/any-status flags. detailed=true is needed to populate dbserverLogicalClusters[] with per-node role information (see Important Notes below).
    - **timeZone** (optional, default "UTC"): time zone used to convert timestamps in the response.
    - **valueType** / **value** (optional, mode 3 only): client-side filtering, same comparator syntax as list_dbservers — comma-separated field paths in valueType matched against comma-separated operands in value. Operators: !value (not), =value (exact), >/</>=/<= (comparison, works on numbers and dates), *value*/value*/*value (contains/starts/ends with). Combine with & (AND) / | (OR) inside one value. Nested paths like properties.<name> or tags.<tagName> are supported, same as list_dbservers.
    - **limit** / **offset** (optional, mode 3 only): pagination applied after filtering, same semantics as list_dbservers.

    **Returned Fields (mode 1/2 — full cluster object, key fields):**
    - id, name, description, physicalClusterName, ipAddresses, fqdns, platformType, databaseType, status, clusterStatus, ownerId, dateCreated, dateModified, properties, tags, dbservers[] (member VMs), dbserverLogicalClusters[] (logical groupings, e.g. the AAG or replica set)

    **Important Notes:**
    - **topology endpoint is not usable.** NDB's own OpenAPI spec documents GET /dpcs/{dbserver-cluster-id}/topology as returning the same schema as this tool, but it was confirmed to return HTTP 404 against a real NDB 2.11 environment — the endpoint is either not deployed or deployed differently than documented. This tool relies solely on GET /dpcs and GET /dpcs/{id}, never on /topology. Do not attempt to call /topology directly.
    - **Identifying the current primary/active node**: the OpenAPI spec's ERADBServerLogicalClusterDTO schema documents \`primaryNodes\`/\`secondaryNodes\` arrays on dbserverLogicalClusters[] entries, but these were confirmed empty/absent in a real NDB 2.11 environment even with detailed=true. The field that is actually populated and reliable is dbserverLogicalClusters[].logicalDbservers[].primary (boolean per node) — and/or dbserverLogicalClusters[].eaDbserverId, which matches the current primary's dbserver ID. Use one of those, not primaryNodes/secondaryNodes, to prepare a preferredPrimaryId for remove_dbserver_cluster_nodes.
    - Call with detailed=true when you need dbserverLogicalClusters[] populated; it is omitted otherwise.
    `,
    inputSchema: {
      dbserverClusterId: z.string().describe('Exact Database Server Cluster ID. If provided, fetches this cluster directly (mode 1) — takes precedence over name.').optional(),
      name: z.string().describe('Exact cluster name, case-insensitive (no wildcards — use valueType/value for partial matches). If provided and dbserverClusterId is not, filters the full cluster list on this name (mode 2).').optional(),
      loadDatabases: z.boolean().describe('Populate a "databases" field on each cluster with its hosted (non-clone) databases.').default(false),
      loadClones: z.boolean().describe('Populate a "clones" field on each cluster with its hosted clone databases.').default(false),
      loadMetrics: z.boolean().describe('Populate additional metrics (memory, compute, etc.) in the response.').default(false),
      detailed: z.boolean().describe('Include additional Database Server Cluster details, including dbserverLogicalClusters[] with per-node role info.').default(false),
      anyStatus: z.boolean().describe('Include clusters regardless of status (e.g. DELETED), not just active ones.').default(false),
      timeZone: z.string().describe('Time zone identifier (e.g. "America/New_York", "UTC") used to convert timestamps in the response.').default('UTC'),
      valueType: z.string().describe('Comma-separated list of attribute names to filter on, mode 3 (full list) only. See tool description for syntax and examples.').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType, mode 3 (full list) only.').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering), mode 3 (full list) only. Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit, mode 3 (full list) only.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListDbserverClusters)
);

server.registerTool(
  'add_dbserver_cluster_nodes',
  {
    description: `Horizontally scale a Database Server Cluster by provisioning new DB Server VM(s) and joining them to it (e.g. adding a node to an Oracle RAC, SQL Server Always On, or MongoDB sharded/replica set cluster).

    **Key Features:**
    - Provisions one or more new DB Server VMs and adds them as nodes to an existing Database Server Cluster
    - Returns an asynchronous NDB operation — use get_operation with the returned operationId to track completion; this can take significant time (VM provisioning, cluster join, secondary database sync)

    **Parameters:**
    - **dbserverClusterId** (required): ID of the Database Server Cluster to add nodes to. Use list_dbserver_clusters to resolve it if not already known.
    - **dbservers** (required, at least one entry): the new node(s) to provision —
      - **name** (required): name for the new DB Server VM
      - **nxClusterId** (required): Nutanix physical cluster ID to provision the new node on. Use list_clusters to find candidate IDs.
      - **ipInfos** (optional): desired static IP address(es) for the new node ({ipType, ipAddresses[]}). Omit to let NDB assign an address automatically.
      - **logicalClusters** (optional in this schema, but see Important Notes — in practice required whenever the target cluster already has logical clusters, which is the common case): engine-specific logical cluster membership/configuration for the node (e.g. {id, properties: [{name, value}]}). The accepted property names depend on the cluster's database engine — e.g. for SQL Server Always On: failover_mode, availability_mode, readable_secondary; for PostgreSQL: failover_mode. Consult NDB documentation for the specific engine rather than assuming a fixed shape.
    - **vmWinLicenseKey** (optional): Windows license key for the new VM(s), for Windows-based engines.
    - **postProvisionScript** (optional): script to execute after each new DB server has been provisioned.
    - **vmDbserverAdminPassword** (optional): local Administrator/root password to set on the new VM(s). Never logged or echoed back by this tool.

    **Returned Fields:**
    - This is an asynchronous NDB operation — use get_operation with the returned operationId to track completion
    - The preview response (requiresUserValidation=true) includes an autoFilledLogicalClusters field when a dbserver's logicalClusters was auto-filled — see Important Notes

    **Important Notes:**
    - nxClusterId must be a valid physical Nutanix cluster ID (see list_clusters), not a Database Server Cluster ID
    - **logicalClusters is effectively required whenever the target cluster has one or more logical clusters** (Patroni, Always On AG, RAC, sharded set, etc. — true for almost every real Database Server Cluster). NDB's API documents the field as optional but rejects the call with HTTP 400 (ERA-INP-0000001) if it's omitted in that case. This tool proactively fetches the target cluster's current dbserverLogicalClusters before both preview and execution to avoid surfacing that raw 400: if the cluster has exactly one logical cluster and a dbserver entry didn't specify one, it is auto-filled and reported back in autoFilledLogicalClusters; if the cluster has more than one (ambiguous) or a given id doesn't match, the call fails immediately with an error listing the valid id/name/type — no need to separately call list_dbserver_clusters and correlate IDs by hand first.
    - Beyond membership (the id), the accepted contents of logicalClusters[].properties are engine-specific and not validated by this tool

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing (vmDbserverAdminPassword is not echoed back) — including any auto-filled logicalClusters, so review the parameters block before resubmitting
    - Must be explicitly set to false, after user confirmation, to actually provision and add the node(s)
    `,
    inputSchema: {
      dbserverClusterId: z.string().describe('ID of the Database Server Cluster to add nodes to. Use list_dbserver_clusters to resolve it if not already known.'),
      dbservers: z.array(z.object({
        name: z.string().describe('Name for the new DB Server VM'),
        nxClusterId: z.string().describe('Nutanix physical cluster ID where the new node will be provisioned. Use list_clusters to find candidate IDs.'),
        ipInfos: z.array(z.object({
          ipType: z.string().describe('IP type, e.g. "VM_IP"').optional(),
          ipAddresses: z.array(z.string()).describe('Desired static IP address(es) for this type').optional()
        })).describe('Optional desired static IP address(es) for the new node. Omit to let NDB assign one automatically.').optional(),
        logicalClusters: z.array(z.object({
          id: z.string().describe('ID of an existing logical cluster on this Database Server Cluster (e.g. the Patroni cluster or Always On AG) for this node to join — see list_dbserver_clusters with detailed=true, field dbserverLogicalClusters[].id'),
          properties: z.array(z.object({
            name: z.string(),
            value: z.union([z.string(), z.number(), z.boolean()])
          })).describe('Engine-specific properties, e.g. failover_mode for PostgreSQL/MSSQL, or availability_mode/readable_secondary for MSSQL Always On. Not validated by this tool — consult NDB documentation for the specific engine.').optional()
        })).describe('Optional in this schema, but effectively required whenever the target cluster already has logical clusters — see the tool description\'s Important Notes. When omitted and the cluster has exactly one logical cluster, this tool auto-fills it; when ambiguous or omitted with more than one, the call fails with the valid id/name/type instead of a raw NDB 400.').optional()
      })).min(1).describe('Node(s) (DB Server VMs) to provision and add to the cluster'),
      vmWinLicenseKey: z.string().describe('Windows license key for the new VM(s) (Windows-based engines only)').optional(),
      postProvisionScript: z.string().describe('Script to execute after each new DB server has been provisioned').optional(),
      vmDbserverAdminPassword: z.string().describe('Local Administrator/root password to set on the new VM(s). Never logged or echoed back by this tool.').optional(),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually add the node(s).').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleAddDbserverClusterNodes)
);

server.registerTool(
  'remove_dbserver_cluster_nodes',
  {
    description: `Horizontally scale down a Database Server Cluster by removing one or more of its DB Server VM nodes (e.g. removing a node from an Oracle RAC, SQL Server Always On, or MongoDB sharded/replica set cluster).

    **Key Features:**
    - Removes one or more existing nodes from a Database Server Cluster, optionally also removing their hosted databases from NDB management and/or physically deleting the VM
    - Returns an asynchronous NDB operation — use get_operation with the returned operationId to track completion; if the node being removed is the current primary, this can trigger a failover first

    **Parameters:**
    - **dbserverClusterId** (required): ID of the Database Server Cluster to remove nodes from. Use list_dbserver_clusters to resolve it if not already known.
    - **dbservers** (required, at least one entry): nodes to remove —
      - **id** (required): ID of the DB Server (cluster node) to remove
      - **removeDatabases** (optional, default false): also remove the databases hosted on this node from NDB management. If false, the node leaves the cluster but its databases are left as-is (not removed).
      - **removeVm** (optional, default false): also physically delete the DB Server VM. The NDB API requires removeDatabases=true whenever removeVm=true — this tool validates that locally and rejects the call with a clear error rather than letting the NDB API reject it.
    - **logicalClusterConfig** (optional): failover guidance, needed only if a node being removed is potentially the current primary of a logical cluster (e.g. a MongoDB replica set primary, or a SQL Server Always On AG primary) —
      - **logicalClusterId** (required): ID of the logical cluster being reconfigured
      - **preferredPrimaryId** (required): ID of the DB Server to fail over to
      Use list_dbserver_clusters with detailed=true and inspect dbserverLogicalClusters[].logicalDbservers[].primary (or eaDbserverId) to try to identify the current primary before filling this in — the OpenAPI spec's primaryNodes/secondaryNodes fields were confirmed not populated on a real NDB 2.11 environment, so this is the only reliable way this server can offer to help. If it's unclear, ask the user which node is primary.

    **Returned Fields:**
    - This is an asynchronous NDB operation — use get_operation with the returned operationId to track completion

    **Important Notes:**
    - This action is destructive when removeDatabases and/or removeVm are set, and cannot be easily undone — removeVm=true physically deletes the VM; removeDatabases=true alone only deprovisions the databases from NDB management
    - removeVm=true without removeDatabases=true is rejected before any API call is made

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually remove the node(s)
    `,
    inputSchema: {
      dbserverClusterId: z.string().describe('ID of the Database Server Cluster to remove nodes from. Use list_dbserver_clusters to resolve it if not already known.'),
      dbservers: z.array(z.object({
        id: z.string().describe('ID of the DB Server (cluster node) to remove'),
        removeDatabases: z.boolean().describe('If true, also removes the databases hosted on this node from NDB management. If false (default), the node is removed from the cluster but its databases are left as-is.').default(false),
        removeVm: z.boolean().describe('If true, also physically deletes the DB Server VM. Requires removeDatabases=true (NDB API constraint, enforced locally by this tool).').default(false)
      })).min(1).describe('Cluster node(s) to remove'),
      logicalClusterConfig: z.array(z.object({
        logicalClusterId: z.string().describe('ID of the logical cluster (e.g. AAG, replica set) being reconfigured'),
        preferredPrimaryId: z.string().describe('ID of the DB Server to fail over to, if the node being removed is the current primary')
      })).describe('Failover guidance, needed only if a node being removed is potentially the current primary of a logical cluster. See tool description for how to identify the current primary.').optional(),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually remove the node(s).').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleRemoveDbserverClusterNodes)
);

server.registerTool(
  'update_dbserver_cluster',
  {
    description: `Update a Database Server Cluster's name, description, and/or tags with precise control over which fields are updated.

    **Key Features:**
    - Partial update: fields you omit are left unchanged; only fields you provide are updated
    - resetName/resetDescription/resetTags let you explicitly clear a field to empty — omitting a field leaves it unchanged, it does not clear it

    **Parameters:**
    - **dbserverClusterId** (required): Database Server Cluster ID. Use list_dbserver_clusters to resolve it if not already known.
    - **name** (optional): New cluster name
    - **description** (optional): New cluster description
    - **tags** (optional): Array of tags with tagId and value properties — replaces the existing tag list entirely when provided
    - **resetName** / **resetDescription** / **resetTags** (optional, default false): Explicitly clear the corresponding field to empty, instead of leaving it unchanged when the field itself is omitted

    **Returned Fields:**
    - Full updated Database Server Cluster object

    **Important Notes:**
    - Tags, when provided, replace the existing tag list entirely (full replace, no merge) — include every tag that should remain assigned, not just the ones being added or changed
    - Tags must exist in NDB before they can be assigned
    - This tool has not been empirically re-verified against a live cluster the way this server's read tools (list_dbserver_clusters) were — the exact interaction between resetName/resetDescription/resetTags and name/description/tags reflects NDB's OpenAPI spec as documented, not an independently confirmed live test
    `,
    inputSchema: {
      dbserverClusterId: z.string().describe('Database Server Cluster ID. Use list_dbserver_clusters to resolve it if not already known.'),
      name: z.string().describe('New cluster name').optional(),
      description: z.string().describe('New cluster description').optional(),
      tags: z.array(z.object({
        tagId: z.string().describe('Tag ID'),
        value: z.string().describe('Tag value')
      })).describe('Database Server Cluster tags — replaces the existing tag list entirely').optional(),
      resetName: z.boolean().describe('Explicitly clear the cluster name to empty, instead of leaving it unchanged when name is omitted').default(false),
      resetDescription: z.boolean().describe('Explicitly clear the cluster description to empty, instead of leaving it unchanged when description is omitted').default(false),
      resetTags: z.boolean().describe('Explicitly clear all tags, instead of leaving them unchanged when tags is omitted').default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateDbserverCluster)
);

server.registerTool(
  'delete_dbserver_cluster',
  {
    description: `Deregister a Database Server Cluster from NDB, either by unregistering it (metadata only, member VM(s) untouched — they remain running in the underlying infrastructure, e.g. AHV) or by physically deleting the cluster's member VM(s) and their storage. delete and remove are mutually exclusive, and behave identically to delete_dbserver's delete/remove — just applied across every member VM of the cluster instead of a single VM.

    **Parameters:**
    - **dbserverClusterId** (required): Database Server Cluster ID. Use list_dbserver_clusters to resolve it if not already known.
    - **delete**: If true, physically deletes the cluster's member VM(s) and their storage from the infrastructure. Mutually exclusive with remove.
    - **remove**: If true, unregisters the cluster (and its member VM(s)) from NDB only (removes NDB metadata/management); the VM(s) are left running untouched in the underlying infrastructure. Mutually exclusive with delete.
    - **forced** (optional): Undocumented in NDB's OpenAPI spec (no description provided there) — believed to force/bypass certain pre-deregistration checks. Use with caution, and only if a normal deregistration fails.

    **Behavior:**
    - Always sets softRemove to false (no soft removal) — mirrors delete_dbserver.
    - NDB's DeregisterDBServerClusterModel additionally has a nested per-member-VM "dbservers": {delete, remove} pair, alongside the top-level delete/remove above. This tool sets the nested pair to the same values as the top-level delete/remove, which matches delete_dbserver's semantics applied per member VM: remove unregisters each VM from NDB only (it stays in the underlying infrastructure); delete physically deletes each VM and its storage.

    **API:** DELETE /dpcs/{dbserverClusterId}

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually deregister the Database Server Cluster`,
    inputSchema: {
      dbserverClusterId: z.string().describe('ID of the Database Server Cluster to deregister. Use list_dbserver_clusters to resolve it if not already known.'),
      delete: z.boolean().describe('If true, physically deletes the cluster\'s member VM(s) and their storage from the infrastructure. Mutually exclusive with remove.').default(false),
      remove: z.boolean().describe('If true, unregisters the cluster and its member VM(s) from NDB only; the VM(s) are left running untouched in the underlying infrastructure. Mutually exclusive with delete.').default(false),
      forced: z.boolean().describe('Undocumented in NDB\'s spec — believed to force/bypass certain deregistration checks. Use with caution.').default(false),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually deregister the Database Server Cluster.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleDeleteDbserverCluster)
);

///////////////////////////////////
// Clone Management (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_clones',
  {
    description: `Get all database clones. Filtering is done using valueType and value fields, which are used to filter the response sent by the NDB API, for flexible filtering.
    You can filter by any of the following attribute names available in the clone object:
    - id: clone id, string
    - name: name of the clone, string
    - description: description of the clone, string
    - ownerId: Id of the user who created the clone, string
    - dateCreated: date when the clone was created
    - dateModified: date when the clone was last modified
    - databaseName: name of the source database, string
    - type: type of the database engine (postgres_engine, oracle_engine, etc.)
    - status: current status of the clone (e.g. "READY", etc.)
    - dbserverLogicalClusterId: ID of the logical cluster the clone is running on
    - timeMachineId: ID of the time machine associated with the clone
    - parentTimeMachineId: ID of the parent time machine (the time machine the clone was created from)
    - timeZone: time zone of the clone
    - tags.<tagName>: filter on the value of a tag assigned to the clone

    Note: engine/software version is not included in the clone object; use get_clone with detailed=true, or list_dbservers with properties.application_version, to check the version of the hosting dbserver.

    Examples:
    - To filter by clone type: valueType = "type", value = "postgres_database"
    - To filter by type and owner: valueType = "type,ownerId", value = "postgres_database,12345"
    - To filter by status not READY: valueType = "status", value = "!READY"
    - To filter by creation date after June 1st, 2025: valueType = "dateCreated", value = ">2025-06-01"

    Hints:
    - You can combine any number of attributes in valueType and value to filter the results. Always try to use the most specific attributes first to reduce the result set.
    - Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers, dotted versions, and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with). Combine values with & (AND) and | (OR) inside a single value.
    - **Unsure of an exact field name or its value format?** Call this tool once with limit=1 and a broad filter (e.g. type) to sample a real record before refining your filter.

    `,
    inputSchema: {
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "type", "type,ownerId")').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType (e.g. "postgres_database", "postgres_database,12345")').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListClones)
);

server.registerTool(
  'get_clone',
  {
    description: 'Get full details for a single clone, identified by ID, name, or source database name. Use list_clones with filters instead when looking at more than one clone.',
    inputSchema: {
      cloneId: z.string().describe('Clone ID, name, or database name'),
      valueType: z.enum(['id', 'name', 'database-name']).describe('Type of identifier').default('id'),
      detailed: z.boolean().describe('Load entities with entire details').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetClone)
);

// create_clone is one of the 5 tools whose handler runs its own strict Zod validation
// (validateAndCollectMissingParams / CreateCloneRequestSchema.safeParse) and returns a
// structured {status:'validation_required'|'validation_error', ...} response instead of failing
// outright — it also fetches engine-specific parameters dynamically from timeMachineId before
// knowing what's required. Per the agreed hybrid rule, its wire-level schema stays fully
// permissive (mirrors CreateCloneRequestSchema's field shapes for LLM guidance, enforces
// nothing, including `timeMachineId`/`name` which tools.ts previously advertised as required but
// never enforced) so McpServer never intercepts a partial/invalid call before the handler's own
// diagnostic path runs.
server.registerTool(
  'create_clone',
  {
    description: `Create a database clone from a time machine, with options to create a new database server or use an existing one.

    **Workflow:**
    Call this tool immediately with the parameters already known (timeMachineId, name, createDbserver, and anything else from the request), rather than researching with list_dbservers/list_databases/list_profiles first — the tool discovers and suggests available servers, profiles, and configurations as part of its own response.
    The tool then returns suggested servers/profiles for review; refine parameters based on user feedback, get explicit user approval of the final configuration, and only then set requiresUserValidation=false to execute.

    **Key features:**
    - Clone from a specific snapshot, or set latestSnapshot=true to skip picking a snapshotId and use the latest available.
    - To clone onto an existing server (createDbserver=false), only authorized dbservers can be used — check with get_authorized_server, or grant access first with add_authorized_server.
    - To clone onto a new server (createDbserver=true), provide the server's configuration.

    **Cluster requirements:**
    By default, a clone can only be created on the same cluster as its time machine. To target a different cluster: grant access with grant_time_machine_access, wait for the time machine to replicate to that cluster, then create the clone there. Use get_time_machine_access to check which clusters already have access.

    **Minimal start parameters:** timeMachineId, name, createDbserver — everything else is suggested by the tool based on the environment.

    **Engine-specific actionArguments:** Each property's exact format constraint (as a \`regex\`) is returned by this tool in \`engineSpecific.required\`/\`optional\` — check it before setting a value instead of guessing. NDB does not validate dependencies *between* optional engine-specific parameters — each one is listed individually in \`engineSpecific.optional\` even when it only makes sense alongside another (e.g. a username without its matching password). Setting one half of such an implicit pair can pass client-side validation but fail deep into cloning. Before finalizing \`actionArguments\`, scan \`engineSpecific.optional\` for any other parameter that looks like it belongs with the one(s) you're setting, and include it too.

    **No cross-engine or cross-session reuse.** The set of accepted \`actionArguments\` names is specific to the current time machine's engine and can differ entirely from one call to the next — even within the same conversation. Never carry over an argument name that worked for a previous provisioning or clone call just because the request looks similar; always derive the accepted names fresh from *this* call's own \`engineSpecific.required\`/\`optional\` (or \`missingParameters\`). An unrecognized name is now rejected locally with the list of valid names for this engine, instead of failing only after NDB has already started cloning.

    **Parameter: requiresUserValidation**
    - Default: true. While true, returns suggested parameters for review instead of cloning.
    - Must be explicitly set to false, after the user has approved every parameter, to actually create the clone.

    **When to use vs other tools:**
    - Use this tool first for any database cloning — don't research with list_* tools beforehand.
    - Use create_dbserver only for a database server without a database.

    **Test mode:** Set testMode=true to return the payload that would be sent to the API without cloning anything — useful for previewing a request.
  `,
    inputSchema: {
      name: z.string().optional(),
      description: z.string().optional(),
      createDbserver: z.boolean().optional(),
      clustered: z.boolean().optional(),
      nxClusterId: z.string().optional(),
      dbserverId: z.string().optional(),
      dbserverClusterId: z.string().optional(),
      dbserverLogicalClusterId: z.string().optional(),
      timeMachineId: z.string().optional(),
      snapshotId: z.string().optional(),
      latestSnapshot: z.boolean().optional(),
      nodeCount: z.number().optional(),
      nodes: z.array(z.object({
        vmName: z.string().optional(),
        computeProfileId: z.string().optional(),
        networkProfileId: z.string().optional(),
        newDbServerTimeZone: z.string().optional(),
        nxClusterId: z.string().optional(),
        dbserverId: z.string().optional(),
        properties: z.array(z.object({
          name: z.string().optional(),
          value: z.union([z.string(), z.number(), z.boolean()]).optional()
        })).optional()
      })).optional(),
      tags: z.array(z.object({
        tagId: z.string().optional(),
        value: z.string().optional()
      })).optional(),
      lcmConfig: z.object({
        databaseLCMConfig: z.object({
          expiryDetails: z.object({
            expiryInDays: z.number().optional(),
            expiryDateTimezone: z.string().optional()
          }).optional(),
          refreshDetails: z.object({
            refreshInDays: z.number().optional(),
            refreshTime: z.string().optional(),
            refreshDateTimezone: z.string().optional()
          }).optional()
        }).optional()
      }).optional(),
      computeProfileId: z.string().optional(),
      networkProfileId: z.string().optional(),
      databaseParameterProfileId: z.string().optional(),
      actionArguments: z.array(z.object({
        name: z.string().optional(),
        value: z.union([z.string(), z.number(), z.boolean()]).optional()
      })).describe("Engine-specific properties. Check engineSpecific.required/optional in this tool's own response for the exact regex/description of each property before setting a value.").optional(),
      requiresUserValidation: z.boolean().optional(),
      testMode: z.boolean().describe("Return the payload that would be sent to the API without cloning anything, for previewing a request.").optional()
    },
    // readOnlyHint reflects the worst case: until requiresUserValidation is set to false, this tool only performs GET reads and returns suggestions.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleCreateClone)
);

server.registerTool(
  'refresh_clone',
  {
    description: `Refresh a clone with latest data.
    **Key Features:**
    - Supports refreshing from a specific snapshot or the latest available snapshot (in that case, no needs to specify snapshotId)

    `,
    inputSchema: {
      cloneId: z.string().describe('Clone ID'),
      snapshotId: z.string().describe('Snapshot ID to refresh from').optional(),
      latestSnapshot: z.boolean().describe('Use latest available snapshot').default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleRefreshClone)
);

server.registerTool(
  'update_clone',
  {
    description: `Update clone name, description, or tags with precise control over which fields are updated.

    **Key Features:**
    - Update clone name, description, and/or tags
    - Control whether to reset fields to default values or keep existing values

    **Parameters:**
    - **cloneId** (required): Clone ID
    - **name** (optional): New clone name
    - **description** (optional): New clone description
    - **tags** (optional): Array of tags with tagId and value properties
    - **resetName** (optional, default: false): When true, resets name to the provided value. When false, keeps existing name if not provided
    - **resetDescription** (optional, default: false): When true, resets description to the provided value. When false, keeps existing description if not provided
    - **resetTags** (optional, default: false): When true, resets tags to the provided value. When false, keeps existing tags if not provided

    **Returned Fields:**
    - Full updated clone object with all properties

    **Use Cases:**
    - Rename a clone for clarity
    - Update clone description to reflect current purpose
    - Add or modify tags for better organization

    **Important Notes:**
    - The reset parameters control the update behavior: set to false to preserve existing values
    - Tags array should contain objects with tagId and value properties
    - Tags must exist in NDB before they can be assigned to clones
    `,
    inputSchema: {
      cloneId: z.string().describe('Clone ID'),
      name: z.string().describe('New clone name').optional(),
      description: z.string().describe('New clone description').optional(),
      tags: z.array(z.object({
        tagId: z.string().describe('Tag ID'),
        value: z.string().describe('Tag value')
      })).describe('Clone tags').optional(),
      resetName: z.boolean().describe('Reset name to the provided value. When false, keeps existing name if not provided').default(false),
      resetDescription: z.boolean().describe('Reset description to the provided value. When false, keeps existing description if not provided').default(false),
      resetTags: z.boolean().describe('Reset tags to the provided value. When false, keeps existing tags if not provided').default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateClone)
);

server.registerTool(
  'delete_clone',
  {
    description: `Delete a clone

    **Key Features:**
    - Removes the clone and its associated resources (delete = true)
    - Can optionally delete the underlying database server (remove = true)

    **Instructions:**
    - Provide the clone ID and specify whether to delete the database server.

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually delete the clone
    `,
    inputSchema: {
      cloneId: z.string().describe('Clone ID'),
      delete: z.boolean().describe('Delete the clone database').default(false),
      remove: z.boolean().describe('Remove the database server VM').default(false),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually delete the clone.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleDeleteClone)
);

///////////////////////////////////
// Database Management (migrated to native Zod schemas)
///////////////////////////////////
server.registerTool(
  'list_databases',
  {
    description: `Get all registered and provisioned database instances with comprehensive filtering options. Returns a list of database objects with summarized information including status, type, ownership, etc.
    The detailed information about each database instance (properties) is not included by default to optimize performance, but can be included by setting the detailed parameter to true.
    The detailed information can be useful in some cases, for instance if you want to get the database version, the VM ip address, listener port, etc.
    If not available with the detailed option, use get_database tool to get detailed information about a specific database instance.

    **Best Practices:**
    - Always use specific filters to get exactly what you need rather than broad queries
    - Use properties filters (requires detailed=true) for version-specific searches
    - Combine multiple filters to narrow results efficiently

    **Available Filters (valueType/value pairs):**
    - **name**: Database instance name in NDB (supports partial matching with *pattern*)
    - **description**: Database instance description text
    - **ownerId**: User ID who owns the database instance (use list_users to resolve usernames)
    - **dateCreated/dateModified**: Date filters (use >YYYY-MM-DD, <YYYY-MM-DD for comparisons)
    - **clustered**: true/false - whether database instance is clustered
    - **eraCreated**: true/false - NDB-provisioned (greenfield) vs registered (brownfield)
    - **databaseName**: Database instance name on the VM (may differ from instance name)
    - **type**: Database engine type (postgres_database, oracle_database, sqlserver_database, mariadb_database, mysql_database, saphana_database, mongodb_database)
    - **status**: Operational status (READY=operational, ERA_DAEMON_UNREACHABLE=agent issues, PROVISIONING=in progress, FAILED=error state)
    - **dbserverLogicalClusterId**: Logical cluster hosting the database
    - **timeMachineId**: Associated time machine for backups
    - **properties.version**: Database engine version. Examples:
      - PostgreSQL: 11, 12, 13, 14, 15, 16 (use >=15.5, >14, etc.)
      - Oracle: 12c, 19c, 21c (use >12c, <19c, etc.)
      - SQL Server: 2016, 2017, 2019, 2022 (use >=2019, etc.)
      Properties are available only if detailed=true.

    **Advanced Filtering:**
    - Operators: !value (not), =value (exact match), >value/<value/>=value/<=value (comparison — works on numbers, dotted versions like 15.10, and dates YYYY-MM-DD), *value*/value*/*value (contains/starts with/ends with, case-insensitive)
    - Combine values with & (AND) and | (OR) inside a single value, e.g. value="postgres_database|oracle_database&!READY" = (postgres OR oracle) AND not READY
    - Nested arrays: tags.<tagName> filters on a tag's value (e.g. valueType="tags.env", value="prod")
    - Multiple filters: combine with comma-separated valueType/value pairs
    - Example: Find PostgreSQL production databases: valueType="type,name", value="postgres_database,*prod*"
    - **Unsure of an exact field/property name or its value format?** Call this tool once with limit=1 and a broad filter (e.g. type) to sample a real record before refining your filter, rather than guessing.

    **Common Use Cases with Examples:**
    - Find PostgreSQL 15.5+ for development: valueType="type,properties.version", value="postgres_database,>=15.5", detailed=true
    - Find production databases by naming pattern: valueType="type,name", value="postgres_database,*prod*"
    - Find problematic databases: valueType="status", value="!READY"
    - Find databases by specific owner: valueType="ownerId", value="12345"
    - Find clustered Oracle databases: valueType="type,clustered", value="oracle_database,true"

    **Performance & Efficiency:** Always use specific filters to reduce result set size. Use detailed=true only when you need properties information for filtering or display.

    **Use Cases:**
    - Find databases by engine type, version or status
    - Locate databases owned by specific users
    - Search for databases with naming patterns
    - Identify problematic databases (non-READY status)
    - Get overview of database infrastructure

    **Scope vs list_dbservers(loadDatabases=true):** This tool has no cluster/dbserver filtering (only dbserverLogicalClusterId, which is a logical grouping, not the Nutanix cluster / nxClusterId). For databases scoped to a specific cluster or dbserver, use list_dbservers with loadDatabases=true instead — and do not also call this tool afterwards "to be safe": it cannot add cluster context, cannot filter by cluster, and would just return the same databases again without the scoping you already have. Only call both if you specifically need a field list_dbservers' nested database entries don't carry (databaseStatus, eraCreated, placeholder, or per-database properties via detailed=true) — in that case, filter this call down to the specific database IDs already found, rather than re-fetching everything. Use this tool directly (without going through list_dbservers) when the request has no cluster/server angle at all — a global, cross-environment view by engine, owner, name pattern, status, or version.
    `,
    inputSchema: {
      detailed: z.boolean().describe('Load database with details contained in properties like db version, VM ip address, listener port, etc.').default(false),
      valueType: z.string().describe('Comma-separated list of attribute names to filter on (e.g. "type" for engine type, "type,status" for multiple filters, "name" for database name search)').optional(),
      value: z.string().describe('Comma-separated list of values corresponding to valueType. Use operators: !value (not), >value/<value (comparison), *value* (contains). Examples: "postgres_database", "READY", "*prod*", "!READY"').optional(),
      limit: z.number().describe('Maximum number of results to return (applied after filtering). Omit to return all matching results.').optional(),
      offset: z.number().describe('Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.').default(0)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleListDatabases)
);

server.registerTool(
  'get_database',
  {
    description: `Get detailed (not filtered) information for a specific database. Returns comprehensive database details including configuration, status, cluster information, and associated resources.

    **When to Use:**
    - Get detailed information about a single, specific database
    - Access database-specific properties not available in list_databases
    - Retrieve complete infrastructure and configuration details
    - DO NOT use for multiple databases - use list_databases with filters instead

    **Unique Information Available (not in list_databases):**
    - Complete database configuration and engine-specific properties
    - Detailed infrastructure information in databaseNodes array
    - Associated dbservers collection with full details
    - Linked databases information with creation details
    - Complete time machine details (when detailed=true)
    - Resource utilization and extended metadata
    - Storage metrics including capacity and usage (when loadMetrics=true)

    **Database Properties (engine-specific):**
    - Oracle: PDB/CDB configuration, tablespace details, archive settings
    - PostgreSQL: extensions, shared_preload_libraries, custom parameters
    - SQL Server: availability groups, backup compression, collation settings
    - All engines: version specifics, port configurations, data paths

    **Infrastructure Details:**
    - databaseNodes array: complete VM and cluster information
    - linkedDatabases array: shows user vs system-created databases (info.created_by)
    - dbservers collection: hosting infrastructure details

    **Storage Metrics (when loadMetrics=true):**
    - Storage capacity of the database
    - Storage currently used by the database

    **Search Options with Examples:**
    - By ID (most precise): databaseId="a1b2c3d4-...", valueType="id"
    - By NDB name: databaseId="MyAppDB", valueType="name"

    **Options:**
    - detailed: Set to true to load complete time machine details and clone counts
    - loadDbserverCluster: Set to true to include hosting cluster information
    - loadMetrics: Set to true to include storage capacity and usage metrics

    **Performance Note:**
    This tool is optimized for single database lookups. For multiple databases, use list_databases with appropriate filters, or list_dbservers with loadDatabases=true for cluster-specific queries.
    `,
    inputSchema: {
      databaseId: z.string().describe('Database identifier - can be NDB database ID, instance name, or internal database name'),
      valueType: z.enum(['id', 'name']).describe('Type of identifier provided').default('id'),
      detailed: z.boolean().describe('Load complete entity details including extended metadata and properties').default(false),
      loadDbserverCluster: z.boolean().describe('Include cluster information for the associated dbserver').default(false),
      loadMetrics: z.boolean().describe('Load storage metrics including capacity and usage statistics for the database').default(false)
    },
    annotations: { readOnlyHint: true, openWorldHint: true }
  },
  makeToolHandler(handleGetDatabase)
);

// provision_database is one of the 5 tools whose handler runs its own strict Zod validation
// (validateAndCollectMissingParams / ProvisionDatabaseRequestSchema.safeParse) and returns a
// structured {status:'validation_required'|'validation_error', ...} response instead of failing
// outright — it also fetches engine-specific parameters dynamically from databaseType before
// knowing what's required. Per the agreed hybrid rule, its wire-level schema stays fully
// permissive (mirrors ProvisionDatabaseRequestSchema's field shapes for LLM guidance, enforces
// nothing, including `databaseType`/`name` which tools.ts previously advertised as required but
// never enforced) so McpServer never intercepts a partial/invalid call before the handler's own
// diagnostic path runs.
server.registerTool(
  'provision_database',
  {
    description: `Provision a new database instance in NDB (greenfield), with an associated time machine for backups and recovery, and optionally a new database server or cluster.

    **Workflow:**
    Call this tool immediately with the parameters already known (databaseType, name, createDbserver, and anything else from the request), rather than researching with list_dbservers/list_databases/list_profiles/list_slas first — the tool discovers and suggests available servers, profiles, and SLA options as part of its own response. If it's unclear whether a new DB server should be created (createDbserver), ask the user before calling.
    The tool then returns suggested profiles/servers/SLA options for review; refine parameters based on user feedback, get explicit user approval of the final configuration, and only then set requiresUserValidation=false to execute.

    **Provisioning options:**
    - Database only, on an existing server (createDbserver=false)
    - Database + new DB server (createDbserver=true)
    - Clustered deployments where supported: Oracle RAC, PostgreSQL cluster, SQL Server Always On AG (preferred) or FCI (no patching support), MySQL cluster

    **Minimal start parameters:** databaseType, name, createDbserver — everything else is suggested by the tool based on the environment.

    **Naming: logical vs physical.** \`name\` is the logical NDB entity name (metadata only, accepts hyphens, has no constraint from the engine). It is entirely independent from the physical database name(s) inside the engine, set via engine-specific \`actionArguments\` (e.g. \`database_names\` for PostgreSQL/MySQL/MariaDB, comma-separated) — a single logical NDB entity can hold several physical databases. Never derive one from the other (e.g. do not turn \`name\`'s hyphens into underscores to build \`database_names\`). When recreating a database that previously existed, ask the user for the original physical database name(s) explicitly rather than guessing from the new \`name\`. Each engine-specific actionArgument's exact format constraint (as a \`regex\`) is returned by this tool in \`engineSpecific.required\`/\`optional\` (or in \`missingParameters\` for a first call) — check it before setting a value instead of guessing, and the tool re-validates every actionArgument against that same regex right before provisioning.

    **Implicit dependencies between optional parameters.** NDB does not validate dependencies *between* optional engine-specific parameters — each one is listed individually in \`engineSpecific.optional\` even when it only makes sense alongside another (e.g. a username without its matching password). Setting one half of such an implicit pair can pass client-side validation but fail deep into provisioning, after the underlying VM has already been created. Before finalizing \`actionArguments\`, scan \`engineSpecific.optional\` for any other parameter that looks like it belongs with the one(s) you're setting, and include it too.

    **No cross-engine or cross-session reuse.** The set of accepted \`actionArguments\` names is specific to the current \`databaseType\` and can differ entirely from one call to the next — even within the same conversation (e.g. \`database_names\` applies to PostgreSQL/MySQL/MariaDB but not to SQL Server, Oracle, MongoDB, or SAP HANA). Never carry over an argument name that worked for a previous provisioning or clone call just because the request looks similar; always derive the accepted names fresh from *this* call's own \`engineSpecific.required\`/\`optional\` (or \`missingParameters\`). An unrecognized name is now rejected locally with the list of valid names for this engine, instead of failing only after NDB has already started provisioning.

    **Profile types:** Software (engine version, e.g. PostgreSQL 15.5), Compute (CPU/RAM/storage sizing), Network (VLAN/IP), Database Parameter (engine tuning, e.g. shared_buffers). Time machine settings (schedule, SLA) control backup frequency and retention — simpler schedules for development, more frequent backups and longer retention for production; enable continuous backups only if the chosen SLA requires them.

    **Parameter: requiresUserValidation**
    - Default: true. While true, returns suggested parameters for review instead of provisioning.
    - Must be explicitly set to false, after the user has approved every parameter, to actually provision.

    **When to use vs other tools:**
    - Use this tool first for any new (greenfield) database — don't research with list_* tools beforehand.
    - Use create_dbserver only for a database server without a database.
    - Use register_database for an existing (brownfield) database.

    **Test mode:** Set testMode=true to return the payload that would be sent to the API without provisioning anything — useful for previewing a request.
    `,
    inputSchema: {
      databaseType: z.enum(['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database', 'saphana_database']).optional(),
      name: z.string().describe("Logical NDB entity name (metadata only). Independent from the physical database name(s) inside the engine (set via actionArguments, e.g. database_names) — never derive one from the other.").optional(),
      createDbserver: z.boolean().optional(),
      clustered: z.boolean().optional(),
      nodes: z.array(z.object({
        vmName: z.string().optional(),
        computeProfileId: z.string().optional(),
        networkProfileId: z.string().optional(),
        newDbServerTimeZone: z.string().optional(),
        nxClusterId: z.string().optional(),
        dbserverId: z.string().optional(),
        properties: z.array(z.object({
          name: z.string().optional(),
          value: z.union([z.string(), z.number(), z.boolean()]).optional()
        })).optional()
      })).optional(),
      databaseDescription: z.string().optional(),
      softwareProfileId: z.string().optional(),
      softwareProfileVersionId: z.string().optional(),
      computeProfileId: z.string().optional(),
      networkProfileId: z.string().optional(),
      dbParameterProfileId: z.string().optional(),
      newDbServerTimeZone: z.string().optional(),
      timeMachineInfo: z.object({
        name: z.string().optional(),
        description: z.string().optional(),
        slaId: z.string().optional(),
        schedule: z.object({
          snapshotTimeOfDay: z.object({ hours: z.number().optional(), minutes: z.number().optional(), seconds: z.number().optional() }).optional(),
          continuousSchedule: z.object({ enabled: z.boolean().optional(), logBackupInterval: z.number().optional(), snapshotsPerDay: z.number().optional() }).optional(),
          weeklySchedule: z.object({ enabled: z.boolean().optional(), dayOfWeek: z.string().optional() }).optional(),
          monthlySchedule: z.object({ enabled: z.boolean().optional(), dayOfMonth: z.number().optional() }).optional(),
          quartelySchedule: z.object({ enabled: z.boolean().optional(), startMonth: z.string().optional(), dayOfMonth: z.number().optional() }).optional(),
          yearlySchedule: z.object({ enabled: z.boolean().describe('Defaults to true if omitted (workaround for an NDB bug where an all-disabled schedule breaks restores; harmless when the SLA has no yearly retention). Set explicitly to override.').optional(), month: z.string().optional(), dayOfMonth: z.number().optional() }).optional()
        }).optional(),
        tags: z.array(z.object({ tagId: z.string().optional(), value: z.string().optional() })).optional(),
        autoTuneLogDrive: z.boolean().optional()
      }).optional(),
      actionArguments: z.array(z.object({
        name: z.string().optional(),
        value: z.union([z.string(), z.number(), z.boolean()]).optional()
      })).describe("Engine-specific properties, e.g. database_names (physical database name(s) in the engine, comma-separated — independent from the top-level name). Check engineSpecific.required/optional in this tool's own response for the exact regex/description of each property before setting a value.").optional(),
      nodeCount: z.number().optional(),
      nxClusterId: z.string().optional(),
      dbserverId: z.string().optional(),
      sshPublicKey: z.string().optional(),
      autoTuneStagingDrive: z.boolean().optional(),
      requiresUserValidation: z.boolean().optional(),
      testMode: z.boolean().optional()
    },
    // readOnlyHint reflects the worst case: until requiresUserValidation is set to false, this tool only performs GET reads and returns suggestions.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleProvisionDatabase)
);

server.registerTool(
  'register_database',
  {
    description: 'Register an existing (brownfield) database with NDB so it can be managed, backed up, and cloned going forward. The database and its data are left untouched on the source server; only NDB management metadata is created. Use provision_database instead to create a new database from scratch.',
    inputSchema: {
      databaseType: z.string().describe('Database engine type (e.g. postgres_database, oracle_database, etc.)'),
      databaseName: z.string().describe('Name of the database to register'),
      vmIp: z.string().describe('IP address of the VM hosting the database'),
      nxClusterId: z.string().describe('Nutanix cluster ID'),
      actionArguments: z.array(z.object({
        name: z.string().optional(),
        value: z.string().optional()
      })).describe('Database-specific configuration arguments').optional()
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleRegisterDatabase)
);

server.registerTool(
  'update_database',
  {
    description: `Update database name, description, or tags with precise control over which fields are updated.

    **Key Features:**
    - Update database name, description, and/or tags
    - Control whether to reset fields to default values or keep existing values
    - Support for flexible field modification

    **Parameters:**
    - **databaseId** (required): Database ID
    - **name** (optional): New database name
    - **description** (optional): New database description
    - **tags** (optional): Array of tags with tagId and value properties
    - **resetName** (optional, default: true): When true, resets name to the provided value. When false, keeps existing name if not provided
    - **resetDescription** (optional, default: true): When true, resets description to the provided value. When false, keeps existing description if not provided
    - **resetTags** (optional, default: true): When true, resets tags to the provided value. When false, keeps existing tags if not provided

    **Returned Fields:**
    - Full updated database object with all properties

    **Use Cases:**
    - Rename a database for clarity
    - Update database description to reflect current purpose
    - Add or modify tags for better organization
    - Partially update database properties
    - Preserve existing values by setting reset flags to false

    **Important Notes:**
    - The reset parameters control the update behavior: set to false to preserve existing values
    - Tags array should contain objects with tagId and value properties
    - Tags must exist in NDB before they can be assigned to databases
    `,
    inputSchema: {
      databaseId: z.string().describe('Database ID'),
      name: z.string().describe('New database name').optional(),
      description: z.string().describe('New database description').optional(),
      tags: z.array(z.object({
        tagId: z.string().describe('Tag ID'),
        value: z.string().describe('Tag value')
      })).describe('Database tags').optional(),
      resetName: z.boolean().describe('Reset name to the provided value. When false, keeps existing name if not provided').default(false),
      resetDescription: z.boolean().describe('Reset description to the provided value. When false, keeps existing description if not provided').default(false),
      resetTags: z.boolean().describe('Reset tags to the provided value. When false, keeps existing tags if not provided').default(false)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleUpdateDatabase)
);

// delete/remove mutual-exclusivity stays a handler-side guard (unchanged from before migration),
// not a schema-level superRefine — see the comment on delete_dbserver's registerTool call above
// for why (upstream SDK issue #2145 blanks the advertised schema for ZodEffects-wrapped schemas).
server.registerTool(
  'remove_database',
  {
    description: 'Remove a database from NDB management. Note: delete and remove are mutually exclusive parameters. Use delete=true to remove the database from NDB AND physically delete it from the dbserver. Use remove=true to remove the database from NDB management only (database remains on the dbserver but is no longer managed by NDB).',
    inputSchema: {
      databaseId: z.string().describe('Database ID'),
      delete: z.boolean().describe('Delete the database from both NDB and the dbserver (physically removes the database). Mutually exclusive with remove.').default(false),
      remove: z.boolean().describe('Remove the database from NDB management only (database remains on dbserver). Mutually exclusive with delete.').default(false),
      deleteTimeMachine: z.boolean().describe('Delete associated time machine').default(false),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually remove the database.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true }
  },
  makeToolHandler(handleRemoveDatabase)
);

// restore_database is one of the 5 tools whose handler runs its own strict Zod validation
// (RestoreDatabaseRequestSchema.safeParse) and returns a structured {status:'validation_error',
// errors} or {status:'user_validation_required', ...} response instead of failing outright. Per
// the agreed hybrid rule, its wire-level schema stays fully permissive (mirrors
// RestoreDatabaseRequestSchema's field shapes for LLM guidance, enforces nothing, including
// `databaseId` which was effectively required in the original zodToJsonSchema-derived schema) so
// McpServer never intercepts a partial/invalid call before the handler's own diagnostic path runs.
server.registerTool(
  'restore_database',
  {
    description: `Restore a database to a specific point in time or from a snapshot. This operation allows you to recover a database to a previous state.

    **Key Features:**
    - Restore to a specific timestamp or snapshot.
    - Supports both full and partial restores.

    **Use Cases:**
    - Recover from accidental data loss.
    - Restore a database to a known good state for testing or troubleshooting.

    **Instructions:**
    - Provide the database ID and the restore parameters (timestamp or snapshot ID).
    - userPitrTimestamp must be using the following format: YYYY-MM-DD HH:mm:ss. It is using GMT so convert it to your local timezone before using it.
    - Ensure the database is in a state that allows restoration.
    - Validate the restore operation using the returned status.
    - If an error occur, stop and wait for instructions.

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the restore parameters for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually restore the database
    - Restoring overwrites the current state of the database with the point-in-time or snapshot data`,
    inputSchema: {
      databaseId: z.string().optional(),
      userPitrTimestamp: z.string().describe('Point-in-time restore timestamp, format YYYY-MM-DD HH:mm:ss (GMT)').optional(),
      snapshotId: z.string().optional(),
      requiresUserValidation: z.boolean().optional(),
      actionArguments: z.array(z.object({
        name: z.enum(['sameLocation', 'newLocationPath']).optional(),
        value: z.union([z.string(), z.boolean()]).optional()
      })).optional()
    },
    // idempotentHint set to false out of caution: re-running restores the same PITR state but re-triggers a service-interrupting operation each time.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleRestoreDatabase)
);

// extend_database_storage has no entry in docs/apispec21011.json — it's exposed by the NDB GUI
// ("Extend Storage") but absent from the OpenAPI spec. Confirmed working against a real NDB
// instance from a captured GUI request (POST /databases/{id}/update/extend-storage). The spec
// being silent about it doesn't mean it doesn't exist — see the caveat this taught us.
server.registerTool(
  'extend_database_storage',
  {
    description: `Add storage capacity to a database's data disk(s), without downtime.

    **Key Features:**
    - Extends the database's data storage by the given amount, on top of its current size

    **Parameters:**
    - **databaseId** (required): Database ID
    - **dataStorageSizeGb** (required): Additional storage to add, in GB (on top of the current size, not the resulting total)
    - **workingDir** (optional, default '/tmp'): Working directory on the database server used during the operation
    - **preScriptCmd** (optional): Command to run before extending storage
    - **postScriptCmd** (optional): Command to run after extending storage

    **Returned Fields:**
    - This is an asynchronous NDB operation — use get_operation with the returned operationId to track completion

    **Important Notes:**
    - Not in NDB's published API spec — exposed by the NDB GUI's "Extend Storage" action; behavior is inferred from a captured GUI request, not official documentation
    - Requires enough free space on the underlying storage container
    - This is an additive, one-way operation — storage cannot be shrunk back through this tool

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually extend the database's storage
    `,
    inputSchema: {
      databaseId: z.string().describe('Database ID'),
      dataStorageSizeGb: z.number().describe('Additional storage to add, in GB (on top of the current size, not the resulting total)'),
      workingDir: z.string().describe('Working directory on the database server used during the operation').default('/tmp'),
      preScriptCmd: z.string().describe('Command to run before extending storage').default(''),
      postScriptCmd: z.string().describe('Command to run after extending storage').default(''),
      requiresUserValidation: z.boolean().describe('When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually extend the database\'s storage.').default(true)
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true }
  },
  makeToolHandler(handleExtendDatabaseStorage)
);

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
): Promise<ValidationResponse | { status: string; message: string; errors?: any[] }> {
  // Surface actionArguments problems (unknown names, regex mismatches, and engine-specific
  // implicit dependencies like SQL Server's authentication_mode/sql_user_name/sql_user_password)
  // at the preview stage too, not just at execution — so a caller following the standard
  // two-phase requiresUserValidation flow sees them before ever proposing a payload for approval,
  // instead of only discovering them via testMode or after requiresUserValidation is set to false.
  const actionArgsError = validateActionArguments(args.actionArguments, inputFile, args.databaseType);
  if (actionArgsError) {
    return actionArgsError;
  }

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
        defaultValue: prop.default_value,
        regex: prop.regex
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

// SQL Server-specific: NDB's own input-file schema lists sql_user_name, sql_user_password and
// authentication_mode as individually optional, but they are conditionally required on each
// other — 'mixed' needs both sql_user_name and sql_user_password, 'windows' (the default when
// authentication_mode is omitted) needs only sql_user_name. NDB does not check this itself, so
// omitting the wrong one fails late (deep into provisioning/cloning, after the VM already
// exists) rather than here. sa_password is also still accepted by NDB's schema but confirmed
// (via live provisioning attempts) to no longer have any effect — silently ignored rather than
// erroring, which is worse than outright rejecting it, so it's rejected here instead.
// These properties only appear in the input-file when a new DB server VM is being created
// (createDbserver: true); skip entirely when attaching to an existing server.
function validateSqlServerActionArguments(
  actionArguments: any[],
  inputFile: any
): { status: string; message: string; errors?: any[] } | null {
  if (!inputFile.properties.some((p: any) => p.name === 'authentication_mode')) {
    return null;
  }

  const getValue = (name: string) => actionArguments.find((arg: any) => arg.name === name)?.value;
  const authMode = String(getValue('authentication_mode') ?? 'windows').toLowerCase();
  const hasUserName = getValue('sql_user_name') !== undefined;
  const hasUserPassword = getValue('sql_user_password') !== undefined;

  const errors: { parameter: string; message: string }[] = [];

  if (getValue('sa_password') !== undefined) {
    errors.push({
      parameter: 'sa_password',
      message: "sa_password is no longer used by NDB and is silently ignored — set the SQL Server admin password via sql_user_password (paired with sql_user_name) instead."
    });
  }

  if (authMode === 'mixed') {
    if (!hasUserName) errors.push({ parameter: 'sql_user_name', message: "sql_user_name is required when authentication_mode is 'mixed'." });
    if (!hasUserPassword) errors.push({ parameter: 'sql_user_password', message: "sql_user_password is required when authentication_mode is 'mixed'." });
  } else if (authMode === 'windows') {
    if (!hasUserName) errors.push({ parameter: 'sql_user_name', message: "sql_user_name is required even when authentication_mode is 'windows' (it names the SQL Server sysadmin login NDB creates/updates)." });
  }

  if (errors.length === 0) return null;
  return {
    status: 'validation_error',
    message: "These SQL Server actionArguments have implicit dependencies that NDB's own schema does not enforce.",
    errors
  };
}

// Validates actionArguments against NDB's own input-file schema for the current engine:
// rejects names NDB doesn't recognize for this databaseType/time machine, and checks known
// names' values against NDB's own regex constraints. This surfaces a clear error here instead
// of an opaque/late NDB API failure (e.g. an "Unexpected argument" after a VM has already been
// created during provisioning) — it also catches an LLM carrying over an actionArgument name
// from a different engine's previous call, since that name simply won't exist in this engine's
// inputFile.properties.
function validateActionArguments(
  actionArguments: any,
  inputFile: any,
  databaseType?: string
): { status: string; message: string; errors?: any[] } | null {
  if (!inputFile?.properties) {
    return null;
  }

  if (databaseType === 'sqlserver_database') {
    const sqlServerError = validateSqlServerActionArguments(Array.isArray(actionArguments) ? actionArguments : [], inputFile);
    if (sqlServerError) {
      return sqlServerError;
    }
  }

  if (!Array.isArray(actionArguments) || actionArguments.length === 0) {
    return null;
  }

  const validNames = inputFile.properties.map((p: any) => p.name);
  const unknownArgs = actionArguments
    .map((arg: any) => arg.name)
    .filter((name: string) => !validNames.includes(name));

  if (unknownArgs.length > 0) {
    return {
      status: 'validation_error',
      message: `These actionArguments are not valid for databaseType '${databaseType}': ${unknownArgs.join(', ')}. Valid names for this engine: ${validNames.join(', ')}.`
    };
  }

  const regexErrors: { parameter: string; value: unknown; regex: string; description?: string }[] = [];
  for (const arg of actionArguments) {
    const prop = inputFile.properties.find((p: any) => p.name === arg.name);
    if (!prop?.regex || arg.value === undefined || arg.value === null) continue;
    let matches: boolean;
    try {
      matches = new RegExp(prop.regex).test(String(arg.value));
    } catch {
      continue; // NDB-provided regex isn't valid JS syntax — skip rather than false-fail
    }
    if (!matches) {
      regexErrors.push({
        parameter: arg.name,
        value: arg.value,
        regex: prop.regex,
        description: prop.description || prop.display_name
      });
    }
  }
  if (regexErrors.length > 0) {
    return {
      status: 'validation_error',
      message: 'One or more actionArguments do not match the format required by NDB.',
      errors: regexErrors
    };
  }

  return null;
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
  return await executeProvisionDatabase(args, args.testMode, inputFile);
}

// Function to execute provisioning with all parameters and testMode
async function executeProvisionDatabase(args: any, testMode?: boolean, inputFile?: any) {
  // Validate args using zod schema
  const result = ProvisionDatabaseRequestSchema.safeParse(args);
  if (!result.success) {
    return {
      status: 'validation_error',
      errors: result.error.issues
    };
  }

  // Validate engine-specific actionArguments against NDB's own input-file schema (names and
  // regex constraints), so a mistake surfaces a clear error here instead of an opaque/late
  // NDB API failure.
  const actionArgsError = validateActionArguments(result.data.actionArguments, inputFile, args.databaseType);
  if (actionArgsError) {
    return actionArgsError;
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
      errors: result.error.issues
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

async function handleExtendDatabaseStorage(args: any) {
  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This adds storage capacity to the database and cannot be undone (the added space cannot be shrunk back through this tool). Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'extend_database_storage',
      parameters: {
        databaseId: args.databaseId,
        dataStorageSizeGb: args.dataStorageSizeGb,
        workingDir: args.workingDir || '/tmp',
        preScriptCmd: args.preScriptCmd || '',
        postScriptCmd: args.postScriptCmd || ''
      }
    };
  }

  // applicationType must match the database's own engine type (e.g. postgres_database)
  const database = await ndbClient.get(`/databases/${args.databaseId}`, { 'value-type': 'id' });

  const data = {
    actionArguments: [
      { name: 'working_dir', value: args.workingDir || '/tmp' },
      { name: 'pre_script_cmd', value: args.preScriptCmd || '' },
      { name: 'post_script_cmd', value: args.postScriptCmd || '' },
      { name: 'data_storage_size', value: args.dataStorageSizeGb }
    ],
    applicationType: database.type
  };
  return await ndbClient.post(`/databases/${args.databaseId}/update/extend-storage`, data);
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
      errors: result.error.issues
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
  const { requiresUserValidation, testMode: _schemaTestMode, ...apiData } = data;

  if (args.testMode) {
    return {
      status: 'test_mode',
      message: 'Test mode enabled. This is the payload that would be sent to the API.',
      payload: apiData
    };
  }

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

async function handleUpdateDbserverCredentials(args: any) {
  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This changes the credentials NDB uses to access this database server. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'update_dbserver_credentials',
      // password/sshPrivateKey deliberately omitted from the echoed parameters
      parameters: {
        dbserverId: args.dbserverId,
        username: args.username,
        sshPublicKey: args.sshPublicKey
      }
    };
  }

  const data = {
    hostId: args.dbserverId,
    username: args.username,
    password: args.password,
    sshPrivateKey: args.sshPrivateKey,
    sshPublicKey: args.sshPublicKey
  };
  return await ndbClient.post(`/dbservers/${args.dbserverId}/creds`, data);
}

async function handleScaleDbserver(args: any) {
  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This vertically scales the database server and may involve a VM reboot / brief downtime. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'scale_dbserver',
      parameters: { dbserverId: args.dbserverId, targetComputeProfileId: args.targetComputeProfileId }
    };
  }

  const data = {
    targetComputeProfileId: args.targetComputeProfileId
  };
  return await ndbClient.post(`/dbservers/${args.dbserverId}/scale`, data);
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
// Database Server Cluster Handlers
///////////////////////////////////
async function handleListDbserverClusters(args: any) {
  const params: any = {
    'load-databases': args.loadDatabases,
    'load-clones': args.loadClones,
    'load-metrics': args.loadMetrics,
    detailed: args.detailed,
    'any-status': args.anyStatus,
    'time-zone': args.timeZone
  };

  // Mode 1: direct lookup by ID — GET /dpcs/{id}, no filtering/pagination (already unitary).
  if (args.dbserverClusterId) {
    const cluster = await ndbClient.get(`/dpcs/${args.dbserverClusterId}`, params);
    return {
      ...cluster,
      properties: mapNameValueProperties(cluster.properties),
      tags: mapTags(cluster.tags)
    };
  }

  // Modes 2 (by name) and 3 (full list): GET /dpcs, map tags/properties only (deliberately no
  // further trim — low expected volume of clusters, and valueType/value should stay able to
  // filter on any field the API returns, not just the ones explicitly named as parameters).
  const fullList = await ndbClient.get('/dpcs', params);
  const mapped = Array.isArray(fullList)
    ? fullList.map((cluster: any) => ({
        ...cluster,
        properties: mapNameValueProperties(cluster.properties),
        tags: mapTags(cluster.tags)
      }))
    : [];

  // Mode 2: exact, case-insensitive name match — no dedicated by-name endpoint exists for /dpcs.
  if (args.name) {
    const needle = args.name.toLowerCase();
    return mapped.filter((cluster: any) => typeof cluster.name === 'string' && cluster.name.toLowerCase() === needle);
  }

  // Mode 3: full list, filtered and paginated.
  const filtered = advancedFilter(mapped, args.valueType, args.value);
  return paginate(filtered, args.limit, args.offset);
}

async function handleAddDbserverClusterNodes(args: any) {
  // The NDB API rejects add-dbservers with a 400 (ERA-INP-0000001) whenever the target cluster
  // already has logical clusters (Patroni, Always On AG, RAC, sharded set, etc. — the common case
  // for a Database Server Cluster) and a new node omits logicalClusters, even though the field is
  // documented as optional. Rather than let that surface as a raw API error after the fact, fetch
  // the cluster's current dbserverLogicalClusters up front — during preview too — and either
  // auto-fill the unambiguous case or fail fast with the exact valid id/name/type, so the caller
  // never has to reverse-engineer a prior list_dbserver_clusters response to recover.
  const cluster = await ndbClient.get(`/dpcs/${args.dbserverClusterId}`, { detailed: true });
  const existingLogicalClusters: { id: string; name: string; type: string }[] = Array.isArray(cluster.dbserverLogicalClusters)
    ? cluster.dbserverLogicalClusters.map((lc: any) => ({ id: lc.id, name: lc.name, type: lc.type }))
    : [];
  const describeLogicalClusters = () =>
    existingLogicalClusters.map(lc => `${lc.name} [${lc.id}] (${lc.type})`).join(', ');

  const autoFilled: string[] = [];
  const dbservers = args.dbservers.map((s: any) => {
    const providedIds: string[] = Array.isArray(s.logicalClusters) ? s.logicalClusters.map((l: any) => l.id) : [];
    let logicalClusters = s.logicalClusters;

    if (existingLogicalClusters.length > 0) {
      if (providedIds.length === 0) {
        if (existingLogicalClusters.length === 1) {
          // Unambiguous: auto-fill and surface it in the preview so it's visible before confirmation.
          logicalClusters = [{ id: existingLogicalClusters[0].id }];
          autoFilled.push(`${s.name} -> logicalClusters: [${existingLogicalClusters[0].name}]`);
        } else {
          throw new McpError(
            ErrorCode.InvalidParams,
            `Database Server Cluster '${cluster.name}' has multiple logical clusters — dbserver '${s.name}' must specify which one to join via logicalClusters[].id. Available: ${describeLogicalClusters()}`
          );
        }
      } else {
        const unknown = providedIds.filter(id => !existingLogicalClusters.some(lc => lc.id === id));
        if (unknown.length > 0) {
          throw new McpError(
            ErrorCode.InvalidParams,
            `dbserver '${s.name}' specifies logicalClusters id(s) ${unknown.join(', ')} which do not match any logical cluster on Database Server Cluster '${cluster.name}'. Available: ${describeLogicalClusters()}`
          );
        }
      }
    }

    return {
      name: s.name,
      nxClusterId: s.nxClusterId,
      ipInfos: s.ipInfos,
      logicalClusters
    };
  });

  const data = {
    id: args.dbserverClusterId,
    dbservers,
    vmWinLicenseKey: args.vmWinLicenseKey,
    postProvisionScript: args.postProvisionScript,
    vmDbserverAdminPassword: args.vmDbserverAdminPassword
  };

  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This provisions new DB Server VM(s) and joins them to the cluster; it can take significant time and may involve reboots or brief downtime on existing nodes. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'add_dbserver_cluster_nodes',
      // vmDbserverAdminPassword deliberately omitted from the echoed parameters
      parameters: {
        dbserverClusterId: args.dbserverClusterId,
        dbservers,
        vmWinLicenseKey: args.vmWinLicenseKey,
        postProvisionScript: args.postProvisionScript
      },
      ...(autoFilled.length > 0 && { autoFilledLogicalClusters: autoFilled })
    };
  }

  return await ndbClient.post(`/dpcs/${args.dbserverClusterId}/add-dbservers`, data);
}

async function handleRemoveDbserverClusterNodes(args: any) {
  for (const s of args.dbservers) {
    if (s.removeVm && !s.removeDatabases) {
      throw new McpError(ErrorCode.InvalidParams, `removeVm requires removeDatabases to also be true (node ${s.id}): the NDB API rejects removeVm=true with removeDatabases=false.`);
    }
  }

  const data = {
    dbservers: args.dbservers.map((s: any) => ({
      id: s.id,
      removeDatabases: s.removeDatabases || false,
      removeVm: s.removeVm || false
    })),
    logicalClusterConfig: args.logicalClusterConfig
  };

  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This removes node(s) from the cluster and, depending on removeDatabases/removeVm, may remove databases from NDB management and/or physically delete VM(s) — it is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'remove_dbserver_cluster_nodes',
      parameters: { dbserverClusterId: args.dbserverClusterId, ...data }
    };
  }

  return await ndbClient.post(`/dpcs/${args.dbserverClusterId}/remove-dbservers`, data);
}

async function handleUpdateDbserverCluster(args: any) {
  const data = {
    name: args.name,
    description: args.description,
    tags: args.tags,
    resetName: args.resetName || false,
    resetDescription: args.resetDescription || false,
    resetTags: args.resetTags || false
  };
  return await ndbClient.put(`/dpcs/${args.dbserverClusterId}`, data);
}

async function handleDeleteDbserverCluster(args: any) {
  if (args.delete && args.remove) {
    throw new McpError(ErrorCode.InvalidParams, 'delete and remove are mutually exclusive: set only one to true.');
  }

  const data = {
    delete: args.delete || false,
    remove: args.remove || false,
    forced: args.forced || false,
    softRemove: false,
    // NDB's DeregisterDBServerClusterModel has a nested per-member-VM dbservers.{delete,remove}
    // pair alongside the top-level flags above; mirrored rather than exposed as separate
    // parameters, since it follows delete_dbserver's semantics applied per member VM (remove
    // unregisters from NDB only, delete also removes the VM and its storage).
    dbservers: {
      delete: args.delete || false,
      remove: args.remove || false
    }
  };

  if (args.requiresUserValidation !== false) {
    return {
      status: 'user_validation_required',
      message: 'This action is destructive and cannot be easily undone. Review the details below and resubmit with requiresUserValidation=false to proceed.',
      operation: 'delete_dbserver_cluster',
      parameters: { dbserverClusterId: args.dbserverClusterId, ...data }
    };
  }

  return await ndbClient.delete(`/dpcs/${args.dbserverClusterId}`, data);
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
  // Validate engine-specific actionArguments against NDB's own input-file schema (names and
  // regex constraints), so a mistake surfaces a clear error here instead of an opaque/late
  // NDB API failure.
  const actionArgsError = validateActionArguments(args.actionArguments, inputFile, args.databaseType);
  if (actionArgsError) {
    return actionArgsError;
  }

  // Remove MCP-specific control parameters before sending to API
  const { requiresUserValidation, testMode, ...apiData } = args;

  if (testMode) {
    return {
      status: 'test_mode',
      message: 'Test mode enabled. This is the payload that would be sent to the API.',
      payload: apiData
    };
  }

  return await ndbClient.post(`/tms/${args.timeMachineId}/clones`, apiData);
}

async function handleRefreshClone(args: any) {
  const data = {
    snapshotId: args.snapshotId,
    latestSnapshot: args.latestSnapshot || false
  };
  return await ndbClient.post(`/clones/${args.cloneId}/refresh`, data);
}

async function handleUpdateClone(args: any) {
  const data: any = {
    name: args.name,
    description: args.description,
    tags: args.tags,
    resetName: args.resetName !== undefined ? args.resetName : false,
    resetDescription: args.resetDescription !== undefined ? args.resetDescription : false,
    resetTags: args.resetTags !== undefined ? args.resetTags : false
  };
  return await ndbClient.patch(`/clones/${args.cloneId}`, data);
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

async function handleTriggerLogCatchup(args: any) {
  const data = {
    forRestore: args.forRestore || false,
    actionArguments: (Array.isArray(args.actionArguments) && args.actionArguments.length > 0)
      ? args.actionArguments
      : [{ name: 'switch_log', value: 'true' }]
  };
  return await ndbClient.post(`/tms/${args.timeMachineId}/log-catchups`, data);
}

async function handleUpdateTimeMachine(args: any) {
  const result = UpdateTimeMachineRequestSchema.safeParse(args);
  if (!result.success) {
    return {
      status: 'validation_error',
      errors: result.error.issues,
    };
  }

  const { timemachine_id, ...data } = result.data;

  // The NDB API only applies slaId/schedule when their matching reset<X> flag is true
  // (confirmed against docs/apispec21011.json's UpdateTimeMachineModel example, which always
  // pairs each field with its reset flag). Deriving the flags here means the caller only needs
  // to supply the field it wants changed, rather than also remembering the paired reset flag.
  if (data.slaId !== undefined) {
    data.resetSla = true;
  }
  if (data.schedule !== undefined) {
    data.resetSchedule = true;
  }

  return await ndbClient.patch(`/tms/${timemachine_id}`, data);
}

// Add Authorized Server to Time Machine
async function handleAddAuthorizedServer(args: any) {
  const { timeMachineId, dbserverIds } = args;

  // Make the API call to add authorized servers
  return await ndbClient.post(`/tms/${timeMachineId}/dbservers`, dbserverIds);
}

// Get Authorized Server for Time Machine
async function handleGetAuthorizedServer(args: any) {
  const { timeMachineId, usable = false } = args;

  // Make the API call to retrieve authorized servers
  return await ndbClient.get(`/tms/${timeMachineId}/candidate-dbservers`, {
    usable
  });
}

// Add these handlers with the other Time Machine Management Handlers section

async function handleGetTimeMachineAccess(args: any) {
  const { timeMachineId } = args;

  // Make the API call to retrieve cluster access
  return await ndbClient.get(`/tms/${timeMachineId}/clusters`);
}

async function handleGrantTimeMachineAccess(args: any) {
  const { timeMachineId, nxClusterId, slaId } = args;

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
  if (args.status) params['status'] = mapOperationStatus(args.status);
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

async function handleUpdateAlert(args: any) {
  // The NDB API only applies resolved/acknowledged when their paired resetResolved/
  // resetAcknowledged flag is true (same pattern as slaId/schedule in UpdateTimeMachineModel —
  // see the update_time_machine fix). Deriving the flags here means the caller only needs to
  // supply the field it wants changed, rather than also remembering the paired reset flag.
  const resetResolved = args.resolved !== undefined ? true : (args.resetResolved || false);
  const resetAcknowledged = args.acknowledged !== undefined ? true : (args.resetAcknowledged || false);

  const payload = args.alertIds.map((id: string) => ({
    id,
    resolved: args.resolved,
    resetResolved,
    acknowledged: args.acknowledged,
    resetAcknowledged
  }));
  return await ndbClient.put('/alerts', payload);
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

// Minimum patched Node.js release per supported line (October 21, 2026 security
// release: CVE-2026-111497 Brotli RCE, TLS hostname bypasses, keep-alive mixup...).
// MCP clients launch the server with whatever `node` is on their PATH, so `engines`
// in package.json is not enough: warn loudly at startup on a vulnerable runtime.
const MIN_PATCHED_NODE: Record<number, [number, number]> = { 22: [23, 4], 24: [22, 1], 26: [12, 1] };

function warnIfVulnerableNode() {
  const [major, minor, patch] = process.versions.node.split('.').map(Number);
  const min = MIN_PATCHED_NODE[major];
  const ok = min
    ? minor > min[0] || (minor === min[0] && patch >= min[1])
    : major > 26;
  if (!ok) {
    console.error(
      `⚠️  Node.js v${process.versions.node} is unsupported or missing the October 2026 security fixes ` +
      `(CVE-2026-111497 and others). Upgrade to v22.23.4, v24.22.1, v26.12.1 or later.`
    );
  }
}

// Start the server
async function main() {
  warnIfVulnerableNode();
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error('🚀 NDB MCP Server running on stdio');
}

main().catch((error) => {
  console.error('❌ Failed to start server:', error);
  process.exit(1);
});
