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
    - Operators: !value (not), >value/<value (comparison), *value* (contains)
    - Multiple filters: combine with comma-separated valueType/value pairs
    - Example: Find PostgreSQL production databases: valueType="type,name", value="postgres_database,*prod*"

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

    **Hint:** For databases on specific clusters, use list_dbservers with loadDatabases=true instead.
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
    - Storage metrics including capacity and usage (when load-metrics=true)

    **Database Properties (engine-specific):**
    - Oracle: PDB/CDB configuration, tablespace details, archive settings
    - PostgreSQL: extensions, shared_preload_libraries, custom parameters
    - SQL Server: availability groups, backup compression, collation settings
    - All engines: version specifics, port configurations, data paths

    **Infrastructure Details:**
    - databaseNodes array: complete VM and cluster information
    - linkedDatabases array: shows user vs system-created databases (info.created_by)
    - dbservers collection: hosting infrastructure details

    **Storage Metrics (when load-metrics=true):**
    - Storage capacity of the database
    - Storage currently used by the database

    **Search Options with Examples:**
    - By ID (most precise): databaseId="a1b2c3d4-...", valueType="id"
    - By NDB name: databaseId="MyAppDB", va                                                                           lueType="name"     

    **Options:**
    - detailed: Set to true to load complete time machine details and clone counts
    - loadDbserverCluster: Set to true to include hosting cluster information
    - load-metrics: Set to true to include storage capacity and usage metrics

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
        'load-metrics': {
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
    description: `🚨 **START HERE FOR ALL DATABASE PROVISIONING** 🚨
Provision a new database instance using NDB with intelligent parameter validation and guided configuration. Creates a database with associated time machine for backups and recovery, and optionally the underlying db server or db cluster.

    **🚨 CRITICAL WORKFLOW - READ FIRST:**
    When users ask about database provisioning, call this tool IMMEDIATELY with minimal parameters.
    DO NOT use list_dbservers, list_databases, list_profiles, or other research tools first.
    This tool will show you all available options as part of its intelligent guidance system.
    IGNORE your instinct to research first - this tool IS the research tool

    **❌ DON'T DO THIS:**
    - Don't use list_dbservers to find available servers first
    - Don't research profiles with list_profiles beforehand  
    - Don't gather cluster information with other tools
    - Don't try to prepare all parameters in advance
    - Don't research existing databases or infrastructure first

    **✅ DO THIS INSTEAD:**
    - Call provision_database immediately with just: databaseType, name, createDbserver, and eventually any information you already know (for example on which cluster to create the database)
    - If you don't know if a DB Server should be created or not (createDbServer parameter), ask the user before proceeding.
    - Let the tool suggest available servers, profiles, and configurations
    - Accept suggestions or refine based on the tool's intelligent recommendations
    - Use other tools and/or ask questions only AFTER this tool provides suggestions, if clarification is needed

    **Provisioning Options:**
    - **Database only**: Deploy on existing DB server (createDbserver=false, tool will suggest available servers)
    - **Database + DB Server**: Create new DB server and database together (createDbserver=true)
    - **Clustered deployments**: Support for Oracle RAC, PostgreSQL cluster, SQL Server Always On AG (preferred)/FCI(patching not supported), MySQL cluster

    **Key Features:**
    - Structured parameter validation system that provides:
        - Core parameter validation (name, type, etc.)
        - Infrastructure parameter validation (profiles, server options)
        - Engine-specific parameter validation with clear requirements
        - Comprehensive validation feedback for each parameter category
    - Intelligent discovery of available DB servers, profiles, and clusters
    - Support for both standalone and clustered deployments (for supported engines)
    - Flexible profile assignment (software, compute, network, database parameter)
    - Guided configuration - provide minimal details and get comprehensive suggestions

    **Minimal Start Parameters (provide these first):**
    - **databaseType**: Database engine (postgres_database, oracle_database, etc.)
    - **name**: Database instance name
    - **createDbserver**: true (new server) or false (use existing server)
    
    All other parameters will be suggested by the tool based on your environment.

    **Profile Types with Examples:**
    - **Software Profile**: Database engine version and configuration (e.g., PostgreSQL 15.5, Oracle 19c Enterprise)
    - **Compute Profile**: CPU, memory, and storage sizing (e.g., 4 vCPU, 16GB RAM, 500GB storage)
    - **Network Profile**: Network settings and VLAN assignment (e.g., production VLAN, static IP)
    - **Database Parameter Profile**: Engine-specific tuning parameters (e.g., shared_buffers, work_mem for PostgreSQL)

    **Time Machine Configuration:**
    Specify time machine settings for automated backups and retention policies, including schedule and SLA requirements. SLA policy defines the backup frequency and retention duration.
    Development databases can use simpler schedules, without continuous backups, while production databases may require more frequent backups and longer retention.
    Default values are part of schema definition but ask for specifics and enable different schedule based on SLA selected (for instance, if the SLA requires continuous backups, enable that in the schedule).

    **CRITICAL WORKFLOW - MANDATORY STEPS:**
    1. START: Call tool with minimal parameters, what you know from user request (databaseType, name, etc.). If you don't know if a DB Server should be created or not (createDbServer parameter), ask the user before proceeding.
    2. REVIEW: Tool shows available suggestions for mandatory parameters:
      - Network profiles
      - Compute profiles
      - Database parameter profiles
      - SLA policies      
      - Database engine specific options     
    3. PAUSE: **** MANDATORY **** WAIT for user feedback on suggested parameters
    4. REFINE: Adjust parameters based on user preferences and resubmit the task. 
    5. VALIDATE: Tool shows final configuration summary, including non mandatory parameters. ask the user if he agrees with the configuration. 
    6. CONFIRM: Get final user approval and set requiresUserValidation=false
    7. EXECUTE: Only then proceed with provisioning

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - Set to false ONLY after user has explicitly approved ALL parameters
    - Forces a pause for user confirmation when true
    - Prevents accidental provisioning without review
    - Must be explicitly set to false to proceed with provisioning

    **CRITICAL INTERACTION RULES:**
    - NEVER execute provisioning immediately after showing suggestions
    - ALWAYS wait for explicit user validation of suggested parameters
    - ALWAYS allow user to modify any suggested parameter
    - If user does not explicitly approve ALL parameters, ask for their preferences

    **When to Use This vs Other Tools:**
    - ✅ Use this tool FIRST for all new database provisioning (greenfield)
    - Use create_dbserver ONLY for DB server without database
    - Use register_database for existing databases (brownfield)
    - Use list_* tools ONLY after this tool provides suggestions, if clarification needed

    **Test Mode:**
    Set testMode=true to return the JSON payload that would be sent to the API, without actually provisioning the database. Useful for debugging, validation, and previewing the request.

    **Example Minimal Start:**
    {
      "databaseType": "postgres_database",
      "name": "my-dev-postgres",
      "requiresUserValidation": true
    }
    
    The tool will then show available DB servers and suggest all other parameters.

    **REMEMBER: This tool is designed to guide you through the entire provisioning process. Don't research beforehand - let it do the work!**
    `,
    inputSchema: provisionDatabaseInputSchema
  },
  {
    name: 'register_database',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Register an existing database with NDB',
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
  // Database Server Management
  {
    name: 'list_dbservers',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Get all database servers. You can include information about databases and/or clones hosted on the db server by using the loadDatabases or loadClones parameters.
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
    - **databases**: number of databases (use valueType = "databases" and value = ">0" for dbservers with at least one database)
    - **databases.<property>**: filter on a property of at least one database (e.g. databases.status, etc.)

    Examples:
    - To filter by dbserver engine type: valueType = "type", value = "postgres_database"
    - To filter by status not READY: valueType = "status", value = "!READY"
    - To filter by name containing 'prod': valueType = "name", value = "*prod*"
    - To get dbservers with at least one database: valueType = "databases", value = ">0"
    - To get dbservers with exactly one database: valueType = "databases", value = "=1"
    - To get dbservers with at least one database in status READY: valueType = "databases.status", value = "READY"
    
    Hints:
    - You can combine any number of attributes in valueType and value to filter the results. Always try to use the most specific attributes first to reduce the result set.
    - You can use operators in value for advanced filtering: !value for negation, >value or <value for comparisons, and *value* for partial (substring) search.
    - Set loadDatabases or loadClones to false to avoid loading and returning the associated databases or clones arrays in the result.
    - Use list_dbservers with loadDatabases set to true if the request asks for databases on a specific cluster. list_databases does not provide information about the dbserver, only the databases themselves.
    - For advanced filtering on nested databases, use valueType like "databases.status" and the corresponding value.
    - ** Always use available filters ** to reduce the result set, as the NDB API can return a large number of databases, especially in large environments. This will help you find the specific database you are looking for quickly.
    - You can combine multiple filters in the same query to narrow down the results, such as filtering by type and status at the same time.
        

    `,
    inputSchema: {
      type: 'object',
      properties: {
        valueType: {
          type: 'string',
          description: 'Comma-separated list of attribute names to filter on (e.g. "type", "type,status")',
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values corresponding to valueType (e.g. "postgres_engine", "postgres_engine,!READY")',
        },
        loadDatabases: {
          type: 'boolean',
          description: 'Load associated databases',
          default: false
        },
        loadClones: {
          type: 'boolean',
          description: 'Load associated clones',
          default: false
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of results to return (applied after filtering). Omit to return all matching results.'
        },
        offset: {
          type: 'integer',
          description: 'Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.',
          default: 0
        }
      },
      required: []
    }
  },
  {
    name: 'get_dbserver',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get database server details',
    inputSchema: {
      type: 'object',
      properties: {
        dbserverId: {
          type: 'string',
          description: 'Database server ID or other identifier'
        },
        valueType: {
          type: 'string',
          description: 'Type of identifier',
          enum: ['id', 'ip', 'name', 'vm-cluster-name', 'vm-cluster-uuid', 'dbserver-cluster-id', 'nx-cluster-id', 'fqdn'],
          default: 'id'
        },
        loadDatabases: {
          type: 'boolean',
          description: 'Load associated databases',
          default: false
        },
        loadClones: {
          type: 'boolean',
          description: 'Load associated clones',
          default: false
        }
      },
      required: ['dbserverId']
    }
  },
  {
    name: 'create_dbserver',
    // readOnlyHint reflects the worst case: until requiresUserValidation is set to false, this tool only performs GET reads and returns suggestions.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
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
    `,
    inputSchema: createDbserverInputSchema
  },
  {
    name: 'register_dbserver',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Register an existing database server with NDB',
    inputSchema: {
      type: 'object',
      properties: {
        vmIp: {
          type: 'string',
          description: 'IP address of the database server VM'
        },
        nxClusterUuid: {
          type: 'string',
          description: 'Nutanix cluster UUID'
        },
        databaseType: {
          type: 'string',
          enum: ['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database']
        },
        username: {
          type: 'string',
          description: 'Username for VM access'
        },
        password: {
          type: 'string',
          description: 'Password for VM access'
        },
        actionArguments: {
          type: 'array',
          description: 'Additional configuration arguments',
          items: {
            type: 'object',
            properties: {
              name: { type: 'string' },
              value: { type: 'string' }
            }
          }
        }
      },
      required: ['vmIp', 'nxClusterUuid', 'databaseType', 'username', 'password']
    }
  },
  {
    name: 'delete_dbserver',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
    inputSchema: {
      type: 'object',
      properties: {
        dbserverId: {
          type: 'string',
          description: 'ID of the Database Server to deregister.'
        },
        delete: {
          type: 'boolean',
          description: 'If true, physically deletes the dbserver VM and its associated storage from the infrastructure. Mutually exclusive with remove.',
          default: false
        },
        remove: {
          type: 'boolean',
          description: 'If true, unregisters the dbserver from NDB only; the VM is left running untouched. Mutually exclusive with delete.',
          default: false
        },
        requiresUserValidation: {
          type: 'boolean',
          description: 'When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually deregister the dbserver.',
          default: true
        }
      },
      required: ['dbserverId']
    }
  },

  // Clone Management
  {
    name: 'list_clones',
    annotations: { readOnlyHint: true, openWorldHint: true },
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

    Examples:
    - To filter by clone type: valueType = "type", value = "postgres_database"
    - To filter by type and owner: valueType = "type,ownerId", value = "postgres_database,12345"
    - To filter by status not READY: valueType = "status", value = "!READY"
    - To filter by creation date after June 1st, 2025: valueType = "dateCreated", value = ">2025-06-01"
    
    Hints:
    - You can combine any number of attributes in valueType and value to filter the results. Always try to use the most specific attributes first to reduce the result set.
    - You can use operators in value for advanced filtering: !value for negation, >value or <value for comparisons, and *value* for partial (substring) search.
    

    `,
    inputSchema: {
      type: 'object',
      properties: {
        valueType: {
          type: 'string',
          description: 'Comma-separated list of attribute names to filter on (e.g. "type", "type,ownerId")',
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values corresponding to valueType (e.g. "postgres_database", "postgres_database,12345")',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of results to return (applied after filtering). Omit to return all matching results.'
        },
        offset: {
          type: 'integer',
          description: 'Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.',
          default: 0
        }
      },
      required: []
    }
  },
  {
    name: 'get_clone',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get clone details by ID, name, or database name',
    inputSchema: {
      type: 'object',
      properties: {
        cloneId: {
          type: 'string',
          description: 'Clone ID, name, or database name'
        },
        valueType: {
          type: 'string',
          description: 'Type of identifier',
          enum: ['id', 'name', 'database-name'],
          default: 'id'
        },
        detailed: {
          type: 'boolean',
          description: 'Load entities with entire details',
          default: false
        }
      },
      required: ['cloneId']
    }
  },
  {
    name: 'create_clone',
    // readOnlyHint reflects the worst case: until requiresUserValidation is set to false, this tool only performs GET reads and returns suggestions.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: `🚨 **START HERE FOR ALL DATABASE CLONING** 🚨
Create a clone from a time machine using NDB with intelligent parameter validation and guided configuration. Creates a database clone with options to create a new database server or use an existing one.

    **🚨 CRITICAL WORKFLOW - READ FIRST:**
    When users ask about database cloning, call this tool IMMEDIATELY with minimal parameters.
    DO NOT use list_dbservers, list_databases, list_profiles, or other research tools first.
    This tool will show you all available options as part of its intelligent guidance system.
    IGNORE your instinct to research first - this tool IS the research tool

    **❌ DON'T DO THIS:**
    - Don't use list_dbservers to find available servers first
    - Don't research profiles with list_profiles beforehand  
    - Don't gather cluster information with other tools
    - Don't try to prepare all parameters in advance
    - Don't research existing databases or infrastructure first

    **✅ DO THIS INSTEAD:**
    - Call create_clone immediately with just: timeMachineId, name, and basic deployment preferences (createDbserver, and eventually any information you already know, for example on which cluster to create the clone)
    - Let the tool suggest available servers, profiles, and configurations
    - Accept suggestions or refine based on the tool's intelligent recommendations
    - Use other tools and/or ask questions only AFTER this tool provides suggestions, if clarification is needed

    **Key Features:**
    - Comprehensive parameter validation system:
        - Core clone parameters validation (name, source, etc.)
        - Infrastructure validation (servers, profiles, etc.)
        - Engine-specific requirements validation
        - Structured feedback for each parameter category
    - Clone from a specific snapshot or the latest available snapshot (if you set latestSnapshot to true, you don't need to provide a snapshotId, the latest one will be automatically picked)
    - Smart parameter suggestion system - provide what you know and get guidance for the rest
    - You can clone to an existing authorized dbvm (createDbserver false) and then provide information about it (dbserverId and others). Pay attention to the case sensitivity. Only authorized dbvms will be suggested. 
    - You can suggest adding authorized dbvms using add_authorized_dbserver tool before calling this tool if no suitable dbvm is available.
    - You can create a new dbvm for the clone (createDbserver true) and then provide information about it. 

    **Cluster Requirements:**
    - By default, clones can only be created on the same cluster where the time machine is available
    - To create a clone on a different cluster:
      1. First grant access to the target cluster using grant_time_machine_access tool
      2. Wait for the time machine to be replicated to the target cluster
      3. Then create the clone on the target cluster
    - Use list_time_machine_access to check which clusters have access to a time machine

    **Guided Workflow Process:**
    1. START: Call tool with minimal parameters (timeMachineId, name, basic preferences)
    2. REVIEW: Tool shows available servers, profiles, and suggests defaults
    3. REFINE: Modify suggestions based on requirements
    4. ASK USER: Always pause and ask user for confirmation before proceeding
    5. CONFIRM: After user approval, set requiresUserValidation=false
    6. EXECUTE: Execute with confirmed parameters

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - Set to false ONLY after user has explicitly approved ALL parameters
    - Forces a pause for user confirmation when true
    - Prevents accidental cloning without review
    - Must be explicitly set to false to proceed with cloning

    **When to Use This vs Other Tools:**
    - ✅ Use this tool FIRST for all database cloning
    - Use create_dbserver ONLY for DB server without database
    - Use list_* tools ONLY after this tool provides suggestions, if clarification needed

    **Minimal Start Parameters (provide these first):**
    - **timeMachineId**: Source time machine ID
    - **name**: Clone database name
    - **createDbserver**: true (new server) or false (use existing server)
    
    All other parameters will be suggested by the tool based on your environment.

    **REMEMBER: This tool is designed to guide you through the entire cloning process. Don't research beforehand - let it do the work! Always pause after each tool call to ask for user feedback.**
  `,
  inputSchema: createCloneInputSchema,
  },
  {
    name: 'refresh_clone',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: true },
    description: `Refresh a clone with latest data.
    **Key Features:**
    - Supports refreshing from a specific snapshot or the latest available snapshot (in that case, no needs to specify snapshotId)

    `,
    inputSchema: {
      type: 'object',
      properties: {
        cloneId: {
          type: 'string',
          description: 'Clone ID'
        },
        snapshotId: {
          type: 'string',
          description: 'Snapshot ID to refresh from'
        },
        latestSnapshot: {
          type: 'boolean',
          description: 'Use latest available snapshot',
          default: false
        }
      },
      required: ['cloneId']
    }
  },
  {
    name: 'delete_clone',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        cloneId: {
          type: 'string',
          description: 'Clone ID'
        },
        delete: {
          type: 'boolean',
          description: 'Delete the clone database',
          default: false
        },
        remove: {
          type: 'boolean',
          description: 'Remove the database server VM',
          default: false
        },
        requiresUserValidation: {
          type: 'boolean',
          description: 'When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually delete the clone.',
          default: true
        }
      },
      required: ['cloneId']
    }
  },

  // Time Machine Management
  {
    name: 'list_time_machines',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Get list of all time machines. Returns a summarized list of time machines with key fields only.

**Returned fields:**
- id, name, description, databaseId, logDriveId, type, status, slaId, scheduleId, ownerId, dateCreated, dateModified, properties (array of {ref_id, name, value, secure, description}), zeroSla, slaSet, continuousRecoveryEnabled, snapshotableState

**Advanced Filtering:**
- You can use operators in value for advanced filtering: !value for negation, >value/<value for comparisons, and *value* for partial (substring) search.
- Multiple filters: combine with comma-separated valueType/value pairs (e.g. valueType="status,type", value="READY,CONTINUOUS")
- You can filter on the number of elements in an array property by using the property name (e.g. valueType="properties", value=">1" for time machines with more than one property)
- You can filter on a property of a nested array by using dot notation (e.g. valueType="properties.name", value="*retention*")
- Examples:
  - Find all time machines in READY status: valueType="status", value="READY"
  - Find time machines with more than one property: valueType="properties", value=">1"
  - Find time machines with a property whose name contains 'retention': valueType="properties.name", value="*retention*"
  - Find time machines not in CONTINUOUS type: valueType="type", value="!CONTINUOUS"
  - Find time machines created after 2024-01-01: valueType="dateCreated", value=">2024-01-01"

**Performance Note:** Always use specific filters to reduce result set size in large environments.
`,
    inputSchema: {
      type: 'object',
      properties: {
        valueType: {
          type: 'string',
          description: 'Comma-separated list of attribute names to filter on (e.g. "status", "type", "properties.name")',
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values corresponding to valueType. Use operators: !value (not), >value/<value (comparison), *value* (contains).',
        },
        limit: {
          type: 'integer',
          description: 'Maximum number of results to return (applied after filtering). Omit to return all matching results.'
        },
        offset: {
          type: 'integer',
          description: 'Number of results to skip before applying limit (for paging through results). Ignored if limit is not set.',
          default: 0
        }
      }
    }
  },
  {
    name: 'get_time_machine',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get time machine details',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'Time machine ID or name'
        },
        valueType: {
          type: 'string',
          description: 'Type of identifier',
          enum: ['id', 'name'],
          default: 'id'
        },
        detailed: {
          type: 'boolean',
          description: 'Load entities with entire details',
          default: false
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'get_time_machine_capability',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get recovery capability of a time machine',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'Time machine ID'
        },
        timeZone: {
          type: 'string',
          description: 'Time zone for timestamps',
          default: 'UTC'
        },
        loadHealth: {
          type: 'boolean',
          description: 'Include health information',
          default: false
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'pause_time_machine',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Pause a time machine. When paused, no new snapshots nor log catchup will be taken until it is resumed.',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'Time machine ID'
        },
        forced: {
          type: 'boolean',
          description: 'Force pause operation',
          default: false
        },
        reason: {
          type: 'string',
          description: 'Reason for pausing'
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'resume_time_machine',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: 'Resume a paused time machine. When resumed, snapshots and log catchup will continue as per the defined schedule and SLA.',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'Time machine ID'
        },
        resetCapability: {
          type: 'boolean',
          description: 'Reset capability after resume',
          default: false
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'update_time_machine',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: `Update a Time Machine's name, description, SLA, schedule, or tags. Supports resetting specific fields to their default values.
    
    **Instructions**
    - Provide the timeMachineId of the Time Machine to update.
    - You can change any of these four fields: name, description, SLA, schedule, or tags.
    - To change a field (except tags), set the corresponding reset<FieldName> parameter to true (e.g., resetName, resetDescription)
    - Changing SLA will trigger an operation, changing other settings will be done immediately.
    - Changing SLA will remove all previous snapshots, so be careful when modifying this field, and warn the user about potential data loss.
    
    `,
    inputSchema: zodToJsonSchema(UpdateTimeMachineRequestSchema),
  },
  {
    name: 'add_authorized_server',
    // idempotentHint unconfirmed: behavior of a second call with the same dbserverIds was not verified against a live NDB instance.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine.'
        },
        dbserverIds: {
          type: 'array',
          items: {
            type: 'string'
          },
          description: 'An array of database server IDs to authorize.'
        }
      },
      required: ['timeMachineId', 'dbserverIds']
    }
  },
  {
    name: 'get_authorized_server',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine.'
        },
        usable: {
          type: 'boolean',
          description: 'Whether to include only usable servers (default: false).',
          default: false
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'get_time_machine_access',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'List all Nutanix clusters that have access to a specific Time Machine, alongside their SLA policies.',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine.'
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'grant_time_machine_access',
    // idempotentHint unconfirmed: behavior of a second call granting the same cluster access was not verified against a live NDB instance.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: true },
    description: `
    Grant access to a time machine to another Nutanix cluster, using a specified SLA policy for that cluster. That SLA can't be higher than the SLA of the source time machine.
    For instance, if the source time machine has a Bronze SLA, you can't use Silver or Gold for the target cluster.
    If slaId is not provided, suggest using the same SLA as the source time machine.
    `,
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine.'
        },
        nxClusterId: {
          type: 'string',
          description: 'The ID of the target Nutanix cluster.'
        },
        slaId: {
          type: 'string',
          description: 'SLA policy ID for the target cluster. If not provided, the same SLA as the source will be used.'
        }
      },
      required: ['timeMachineId', 'nxClusterId', 'slaId']
    }},
  {
    name: 'get_tms_health_summary',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_backup_health',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine to get backup health information for'
        }
      },
      required: ['timeMachineId']
    }
  },

  // Snapshot Management
  {
    name: 'list_snapshots',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get list of all snapshots',
    inputSchema: {
      type: 'object',
      properties: {
        valueType: {
          type: 'string',
          description: 'Filter type',
          enum: ['type', 'status', 'protection-domain-id', 'database-node', 'snapshot-id', 'time-machine', 'latest']
        },
        value: {
          type: 'string',
          description: 'Filter value'
        },
        databaseIds: {
          type: 'string',
          description: 'Comma-separated database IDs'
        },
        limit: {
          type: 'integer',
          description: 'Number of snapshots to return',
          default: 100
        }
      }
    }
  },
  {
    name: 'get_snapshot',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get snapshot details by ID',
    inputSchema: {
      type: 'object',
      properties: {
        snapshotId: {
          type: 'string',
          description: 'Snapshot ID'
        },
        timeZone: {
          type: 'string',
          description: 'Time zone for timestamps',
          default: 'UTC'
        }
      },
      required: ['snapshotId']
    }
  },
  {
    name: 'take_snapshot',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Take a snapshot of a time machine',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'Time machine ID'
        },
        name: {
          type: 'string',
          description: 'Snapshot name'
        },
        expireInDays: {
          type: 'integer',
          description: 'Snapshot expiry in days'
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'delete_snapshot',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
    description: `Delete a snapshot.

    **Parameter: requiresUserValidation**
    - Default: true (requires explicit user validation)
    - While true, returns the operation details for review instead of executing
    - Must be explicitly set to false, after user confirmation, to actually delete the snapshot`,
    inputSchema: {
      type: 'object',
      properties: {
        snapshotId: {
          type: 'string',
          description: 'Snapshot ID'
        },
        requiresUserValidation: {
          type: 'boolean',
          description: 'When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually delete the snapshot.',
          default: true
        }
      },
      required: ['snapshotId']
    }
  },
  {
    name: 'replicate_snapshot',
    // idempotentHint unconfirmed: behavior of a second call replicating the same snapshot was not verified against a live NDB instance.
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
    description: 'Replicate a snapshot to one or more Nutanix clusters for distributed data protection and disaster recovery',
    inputSchema: {
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'Time Machine ID containing the snapshot'
        },
        snapshotId: {
          type: 'string',
          description: 'Snapshot ID to replicate'
        },
        nxClusterIds: {
          type: 'array',
          items: {
            type: 'string'
          },
          description: 'Array of Nutanix cluster IDs where snapshot should be replicated'
        }
      },
      required: ['timeMachineId', 'snapshotId', 'nxClusterIds']
    }
  },

  // Cluster Management
  {
    name: 'list_clusters',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
- Operators: !value (not), >value/<value (comparison), *value* (contains)
- Multiple filters: combine with comma-separated valueType/value pairs
- Examples:
  - Find clusters with name containing 'prod': valueType="name", value="*prod*"
  - Find clusters with more than one IP: valueType="ipAddresses", value=">1"
  - Find clusters not in READY status: valueType="status", value="!READY"
  - Find clusters created after 2024-01-01: valueType="dateCreated", value=">2024-01-01"

**Performance Note:** Always use specific filters to reduce result set size in large environments.
`,
    inputSchema: {
      type: 'object',
      properties: {
        valueType: {
          type: 'string',
          description: 'Comma-separated list of attribute names to filter on (e.g. "name", "status,cloudType")',
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values corresponding to valueType. Use operators: !value (not), >value/<value (comparison), *value* (contains).',
        }
      }
    }
  },
  {
    name: 'get_cluster',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get cluster details by ID',
    inputSchema: {
      type: 'object',
      properties: {
        clusterId: {
          type: 'string',
          description: 'Cluster ID'
        }
      },
      required: ['clusterId']
    }
  },
  {
    name: 'get_cluster_by_name',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get cluster details by name',
    inputSchema: {
      type: 'object',
      properties: {
        clusterName: { type: 'string', description: 'Cluster name' }
      },
      required: ['clusterName']
    }
  },

  // Profile Management
  {
    name: 'list_profiles',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
- Operators: !value (not), >value/<value (comparison), *value* (contains)
- Multiple filters: combine with comma-separated valueType/value pairs
- Example: Find all user-defined PostgreSQL software profiles with at least 2 published versions: valueType="engineType,type,systemProfile,versions.length,versions.published", value="postgres_database,Software,false,>=2,true"

**Available valueType fields:**
- **id, name, description, owner, engineType, type, nxClusterId, dbVersion, systemProfile, dateCreated, dateModified** (top-level)
- **versions.length**: Number of versions
- **versions.<property>**: Any property of a version (e.g. versions.name, versions.published)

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
      type: 'object',
      properties: {
        engine: {
          type: 'string',
          description: 'Filter by database engine',
          enum: ['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database']
        },
        type: {
          type: 'string',
          description: 'Filter by profile type',
          enum: ['Software', 'Compute', 'Network', 'Database_Parameter', 'WindowsDomain']
        },
        valueType: {
          type: 'string',
          description: 'Comma-separated list of fields to filter on (e.g. "name,type,systemProfile")'
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values to filter by (e.g. "*prod*,Software,false")'
        }
      }
    }
  },
  {
    name: 'get_profile',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get profile details by ID or name',
    inputSchema: {
      type: 'object',
      properties: {
        profileId: {
          type: 'string',
          description: 'Profile ID or name'
        },
        byName: {
          type: 'boolean',
          description: 'Whether to search by name instead of ID',
          default: false
        },
        engine: {
          type: 'string',
          description: 'Filter by database engine (required when searching by name)',
          enum: ['oracle_database', 'postgres_database', 'sqlserver_database', 'mariadb_database', 'mysql_database', 'mongodb_database']
        },
        type: {
          type: 'string',
          description: 'Filter by profile type (required when searching by name)',
          enum: ['Software', 'Compute', 'Network', 'Database_Parameter']
        }
      },
      required: ['profileId']
    }
  },

  // SLA Management
  {
    name: 'list_slas',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get list of all SLAs',
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_sla',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get SLA details by ID or name',
    inputSchema: {
      type: 'object',
      properties: {
        slaId: {
          type: 'string',
          description: 'SLA ID or name'
        },
        byName: {
          type: 'boolean',
          description: 'Whether to search by name instead of ID',
          default: false
        }
      },
      required: ['slaId']
    }
  },

  // Operations and Monitoring
  {
    name: 'list_operations',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Get list of operations (short info) with all supported filters from the NDB API.

**Available parameters:**
- dbserverId: Filter by database server ID
- eraServer: Filter by era server (boolean)
- ip: Filter by IP address
- clientId: Filter by client ID
- status: Filter by operation status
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
- List all failed operations in the last 7 days: status="FAILED", days="7"
- List operations for a specific database: entityId="<db-id>"
- List only user-triggered operations: userTriggered=true
`,
    inputSchema: {
      type: 'object',
      properties: {
        dbserverId: { type: 'string', description: 'Filter by database server ID' },
        eraServer: { type: 'boolean', description: 'Filter by era server' },
        ip: { type: 'string', description: 'Filter by IP address' },
        clientId: { type: 'string', description: 'Filter by client ID' },
        status: { type: 'string', description: 'Filter by operation status' },
        type: { type: 'string', description: 'Filter by operation type' },
        hideSubops: { type: 'boolean', description: 'Hide sub-operations' },
        systemTriggered: { type: 'boolean', description: 'Filter by system-triggered operations' },
        userTriggered: { type: 'boolean', description: 'Filter by user-triggered operations' },
        scheduled: { type: 'boolean', description: 'Filter by scheduled operations' },
        dateSubmitted: { type: 'string', description: 'Filter by submission date' },
        fromTime: { type: 'string', description: 'Filter by start time' },
        toTime: { type: 'string', description: 'Filter by end time' },
        days: { type: 'string', description: 'Number of days to look back' },
        entityId: { type: 'string', description: 'Filter by entity ID' },
        entityName: { type: 'string', description: 'Filter by entity name' },
        entityType: { type: 'string', description: 'Filter by entity type' },
        timeZone: { type: 'string', description: 'Time zone for timestamps (default: UTC)' },
        descending: { type: 'boolean', description: 'Sort descending' },
        operationId: { type: 'string', description: 'Filter by operation ID' },
        timestamp: { type: 'string', description: 'Filter by timestamp' },
        limit: { type: 'string', description: 'Limit number of results' }
      }
    }
  },
  {
    name: 'get_operation',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get operation details by ID',
    inputSchema: {
      type: 'object',
      properties: {
        operationId: {
          type: 'string',
          description: 'Operation ID'
        },
        timeZone: {
          type: 'string',
          description: 'Time zone for timestamps',
          default: 'UTC'
        }
      },
      required: ['operationId']
    }
  },

  // Alerts
  {
    name: 'list_alerts',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Get list of all alerts with advanced filtering options. Returns a reduced set of fields for each alert.

**API-side filters:**
- resolved: Filter by resolution status
- timeInterval: Time interval filter

**Advanced Filtering (MCP server-side):**
- Use valueType/value to filter the result set after mapping. Supports all returned fields, including status, severity, type, entityType, entityId, entityName, dateCreated, resolved, acknowledged, etc.
- Operators: !value (not), >value/<value (comparison), *value* (contains)
- Multiple filters: combine with comma-separated valueType/value pairs
- Examples:
  - Find unresolved critical alerts: valueType="status,severity,resolved", value="OPEN,CRITICAL,false"
  - Find alerts for a specific entity: valueType="entityId", value="<id>"
  - Find alerts acknowledged by a user: valueType="acknowledgedBy", value="*admin*"
`,
    inputSchema: {
      type: 'object',
      properties: {
        resolved: { type: 'string', description: 'Filter by resolution status' },
        timeInterval: { type: 'string', description: 'Time interval filter' },
        valueType: { type: 'string', description: 'Comma-separated list of attribute names to filter on (e.g. "status,severity")' },
        value: { type: 'string', description: 'Comma-separated list of values corresponding to valueType' }
      }
    }
  },
  {
    name: 'get_alert',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get alert details by ID',
    inputSchema: {
      type: 'object',
      properties: {
        alertId: {
          type: 'string',
          description: 'Alert ID'
        }
      },
      required: ['alertId']
    }
  },

  // User Management
  {
    name: 'list_users',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: `Get all NDB users. Filtering is done using valueType and value fields, which are used to filter the response sent by the NDB API, for flexible filtering.
    
    You can filter by any of the following attribute names available in the user object:
    - username: user login, string
    - email: user email, string
    - isExternalAuth: true if user is authenticated on an external directory (Active Directory), boolean
    - passwordExpired: true if password is expired, boolean
    
    Examples:
    - To filter by username: valueType = "username", value = "admin"
    - To filter by isExternalAuth: valueType = "isExternalAuth", value = "true"
    - To filter by username and passwordExpired: valueType = "username,passwordExpired", value = "admin,true"
`,
    inputSchema: {
      type: 'object',
      properties: {
        valueType: {
          type: 'string',
          description: 'Comma-separated list of attribute names to filter on (e.g. "username", "username,isExternalAuth")',
        },
        value: {
          type: 'string',
          description: 'Comma-separated list of values corresponding to valueType (e.g. "admin", "admin,true")',
        }
      },
      required: []
    }
  },
  {
    name: 'get_user',
    annotations: { readOnlyHint: true, openWorldHint: true },
    description: 'Get user details by user ID',
    inputSchema: {
      type: 'object',
      properties: {
        userId: {
          type: 'string',
          description: 'User ID'
        }
      },
      required: ['userId']
    }
  },
  {
    name: 'list_roles',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_current_user',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
    - Validate authentication and permissions
    `,
    inputSchema: {
      type: 'object',
      properties: {},
      required: []
    }
  },

  // Tag Management
  {
    name: 'list_tags',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        entityType: {
          type: 'string',
          description: 'Filter tags by entity type',
          enum: ['DATABASE', 'TIME_MACHINE', 'CLONE', 'DATABASE_SERVER']
        },
        id: {
          type: 'string',
          description: 'Filter tags by tag ID'
        },
        name: {
          type: 'string',
          description: 'Filter tags by tag name'
        }
      },
      required: []
    }
  },
  {
    name: 'create_tag',
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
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
      type: 'object',
      properties: {
        name: {
          type: 'string',
          description: 'The name of the tag'
        },
        entityType: {
          type: 'string',
          description: 'Type of entity this tag applies to',
          enum: ['DATABASE', 'TIME_MACHINE', 'CLONE', 'DATABASE_SERVER']
        },
        description: {
          type: 'string',
          description: 'Description for the tag'
        },
        required: {
          type: 'boolean',
          description: 'Whether this tag is required for entities',
          default: false
        },
        status: {
          type: 'string',
          description: 'Tag status',
          enum: ['ENABLED', 'DEPRECATED'],
          default: 'ENABLED'
        }
      },
      required: ['name', 'entityType']
    }
  },
  {
    name: 'update_tag',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The ID of the tag to update'
        },
        name: {
          type: 'string',
          description: 'New name for the tag'
        },
        owner: {
          type: 'string',
          description: 'Owner ID for the tag'
        },
        description: {
          type: 'string',
          description: 'New description for the tag'
        },
        required: {
          type: 'boolean',
          description: 'Whether this tag is required for entities'
        },
        status: {
          type: 'string',
          description: 'Tag status',
          enum: ['ENABLED', 'DEPRECATED']
        }
      },
      required: ['id', 'name', 'owner']
    }
  },
  {
    name: 'delete_tag',
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        id: {
          type: 'string',
          description: 'The ID of the tag to delete'
        },
        requiresUserValidation: {
          type: 'boolean',
          description: 'When true (default), returns the operation details for review instead of executing. Must be explicitly set to false, after user confirmation, to actually delete the tag.',
          default: true
        }
      },
      required: ['id']
    }
  },

  // Storage Consumption & Monitoring
  {
    name: 'get_storage_overview',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
    inputSchema: {
      type: 'object',
      properties: {}
    }
  },
  {
    name: 'get_tms_storage_overview',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        viewType: {
          type: 'string',
          enum: ['TOPTMS', 'CLUSTERS'],
          default: 'CLUSTERS',
          description: 'View type for grouping storage metrics - TOPTMS for top Time Machines, CLUSTERS (default) for cluster grouping'
        }
      }
    }
  },
  {
    name: 'get_tms_consumption',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine'
        }
      },
      required: ['timeMachineId']
    }
  },
  {
    name: 'get_tms_storage_trend',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        timeMachineId: {
          type: 'string',
          description: 'The ID of the Time Machine'
        },
        clusterId: {
          type: 'string',
          description: 'The ID of the cluster'
        },
        trendEntity: {
          type: 'string',
          enum: ['SNAPSHOT', 'LOG_BACKUP'],
          description: 'Entity type to trend (SNAPSHOT or LOG_BACKUP)',
          default: 'SNAPSHOT'
        },
        limitDays: {
          type: 'integer',
          description: 'Number of days for historical data (minimum 15 for future trends)',
          default: 30
        }
      },
      required: ['timeMachineId', 'clusterId']
    }
  },
  {
    name: 'get_cluster_storage_trend',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        clusterId: {
          type: 'string',
          description: 'The ID of the cluster'
        },
        limitDays: {
          type: 'integer',
          description: 'Number of days for historical data (minimum 15 for future trends)',
          default: 30
        }
      },
      required: ['clusterId']
    }
  },
  {
    name: 'get_source_storage_trend',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        sourceId: {
          type: 'string',
          description: 'The ID of the source (database)'
        },
        limitDays: {
          type: 'integer',
          description: 'Number of days for historical data (minimum 15 for future trends)',
          default: 30
        }
      },
      required: ['sourceId']
    }
  },
  {
    name: 'get_clone_storage_trend',
    annotations: { readOnlyHint: true, openWorldHint: true },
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
      type: 'object',
      properties: {
        cloneId: {
          type: 'string',
          description: 'The ID of the clone'
        },
        limitDays: {
          type: 'integer',
          description: 'Number of days for historical data (minimum 15 for future trends)',
          default: 30
        }
      },
      required: ['cloneId']
    }
  }
];
