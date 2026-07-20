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
  // Database Management
  ////////////////////////
 
  {
    name: 'list_databases',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        detailed: {
          type: 'boolean',
          description: 'Load database with details contained in properties like db version, VM ip address, listener port, etc.',
          default: false
        },
        valueType: {
          type: 'string',
          description: 'Comma-separated list of attribute names to filter on (e.g. \"type\" for engine type, \"type,status\" for multiple filters, \"name\" for database name search)',
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values corresponding to valueType. Use operators: !value (not), >value/<value (comparison), *value* (contains). Examples: \"postgres_database\", \"READY\", \"*prod*\", \"!READY\"',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of results to return (applied after filtering). Omit to return all matching results.'
        },
        offset: {
          type: 'integer',
          description: 'Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.',
          default: 0
        },

      },
      required: []
    }
  },
  {
    name: 'get_database',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        databaseId: {
          type: 'string',
          description: 'Database identifier - can be NDB database ID, instance name, or internal database name'
        },
        valueType: {
          type: 'string',
          description: 'Type of identifier provided',
          enum: ['id', 'name'],
          default: 'id'
        },
        detailed: {
          type: 'boolean',
          description: 'Load complete entity details including extended metadata and properties',
          default: false
        },
        loadDbserverCluster: {
          type: 'boolean',
          description: 'Include cluster information for the associated dbserver',
          default: false
        },
        loadMetrics: {
          type: 'boolean',
          description: 'Load storage metrics including capacity and usage statistics for the database',
          default: false
        }
      },
      required: ['databaseId']
    }
  },
  {
    name: 'provision_database',
    // readOnlyHint reflects the worst case: until requiresUserValidation is set to false, this tool only performs GET reads and returns suggestions.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: `Provision a new database instance in NDB (greenfield), with an associated time machine for backups and recovery, and optionally a new database server or cluster.

    **Workflow:**
    Call this tool immediately with the parameters already known (databaseType, name, createDbserver, and anything else from the request), rather than researching with list_dbservers/list_databases/list_profiles/list_slas first — the tool discovers and suggests available servers, profiles, and SLA options as part of its own response. If it's unclear whether a new DB server should be created (createDbserver), ask the user before calling.
    The tool then returns suggested profiles/servers/SLA options for review; refine parameters based on user feedback, get explicit user approval of the final configuration, and only then set requiresUserValidation=false to execute.

    **Provisioning options:**
    - Database only, on an existing server (createDbserver=false)
    - Database + new DB server (createDbserver=true)
    - Clustered deployments where supported: Oracle RAC, PostgreSQL cluster, SQL Server Always On AG (preferred) or FCI (no patching support), MySQL cluster

    **Minimal start parameters:** databaseType, name, createDbserver — everything else is suggested by the tool based on the environment.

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
    inputSchema: provisionDatabaseInputSchema
  },
  {
    name: 'register_database',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Register an existing (brownfield) database with NDB so it can be managed, backed up, and cloned going forward. The database and its data are left untouched on the source server; only NDB management metadata is created. Use provision_database instead to create a new database from scratch.',
    inputSchema: {
      type: 'object',
      properties: {
        databaseType: {
          type: 'string',
          description: 'Database engine type (e.g. postgres_database, oracle_database, etc.)'
        },
        databaseName: {
          type: 'string',
          description: 'Name of the database to register'
        },
        vmIp: {
          type: 'string',
          description: 'IP address of the VM hosting the database'
        },
        nxClusterId: {
          type: 'string',
          description: 'Nutanix cluster ID'
        },
        actionArguments: {
          type: 'array',
          description: 'Database-specific configuration arguments',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' }
            }
          }
        }
      },
      required: ['databaseType', 'databaseName', 'vmIp', 'nxClusterId']
    }
  },
  {
    name: 'update_database',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        databaseId: {
          type: 'string',
          description: 'Database ID'
        },
        name: {
          type: 'string',
          description: 'New database name'
        },
        description: {
          type: 'string',
          description: 'New database description'
        },
        tags: {
          type: 'array',
          description: 'Database tags',
          items: {
            type: 'object',
            properties: {
              tagId: {
                type: 'string',
                description: 'Tag ID'
              },
              value: {
                type: 'string',
                description: 'Tag value'
              }
            },
            required: ['tagId', 'value']
          }
        },
        resetName: {
          type: 'boolean',
          description: 'Reset name to the provided value. When false, keeps existing name if not provided',
          default: false
        },
        resetDescription: {
          type: 'boolean',
          description: 'Reset description to the provided value. When false, keeps existing description if not provided',
          default: false
        },
        resetTags: {
          type: 'boolean',
          description: 'Reset tags to the provided value. When false, keeps existing tags if not provided',
          default: false
        }
      },
      required: ['databaseId']
    }
  },
  {
    name: 'remove_database',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: 'Remove a database from NDB management. Note: delete and remove are mutually exclusive parameters. Use delete=true to remove the database from NDB AND physically delete it from the dbserver. Use remove=true to remove the database from NDB management only (database remains on the dbserver but is no longer managed by NDB).',
    inputSchema: {
      type: 'object',
      properties: {
        databaseId: {
          type: 'string',
          description: 'Database ID'
        },
        delete: {
          type: 'boolean',
          description: 'Delete the database from both NDB and the dbserver (physically removes the database). Mutually exclusive with remove.',
          default: false
        },
        remove: {
          type: 'boolean',
          description: 'Remove the database from NDB management only (database remains on dbserver). Mutually exclusive with delete.',
          default: false
        },
        deleteTimeMachine: {
          type: 'boolean',
          description: 'Delete associated time machine',
          default: false
        },
        requiresUserValidation: {
          type: 'boolean',
          description: 'When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually remove the database.',
          default: true
        }
      },
      required: ['databaseId']
    }
  },
  {
    name: 'restore_database',
    // idempotentHint set to false out of caution: re-running restores the same PITR state but re-triggers a service-interrupting operation each time.
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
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
    inputSchema: zodToJsonSchema(RestoreDatabaseRequestSchema)
  },
  // Database Server Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Clone Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Time Machine Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Snapshot Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Cluster Management, Profile Management, SLA Management, Operations and Monitoring, Alerts,
  // User Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
  // Tag Management: migrated to McpServer.registerTool with native Zod schemas (see index.ts).

  // Storage Consumption & Monitoring: migrated to McpServer.registerTool with native Zod schemas (see index.ts).
];
