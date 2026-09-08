# API Reference

This document provides comprehensive reference for all NDB MCP Server tools and their parameters.

## Overview

The NDB MCP Server provides 61 tools organized into the following categories:
- **Databases** (7 tools): Core database management operations
- **Database Servers** (6 tools): Database server management
- **Clones** (5 tools): Database cloning and refresh operations
- **Time Machines** (12 tools): Backup, recovery, and cross-cluster access management
- **Snapshots** (5 tools): Point-in-time snapshot and replication operations
- **Infrastructure** (11 tools): Clusters, profiles, SLAs, operations, and alerts
- **User Management** (4 tools): NDB users, roles, and the current authenticated user
- **Tags** (4 tools): Tag management for entity organization
- **Storage Consumption & Monitoring** (7 tools): Storage trends and capacity planning

## Authentication

All tools require authentication via environment variables:

```bash
NDB_BASE_URL=https://your-ndb-server.com
NDB_USERNAME=your-username
NDB_PASSWORD=your-password
NDB_TIMEOUT=30000        # Optional, default 30s
NDB_VERIFY_SSL=true      # Optional, default true
```

## Database Tools

### `list_databases`
List all databases registered with NDB.

**Parameters:**
- `valueType` / `value` (optional): Comma-separated attribute names to filter on — not a fixed identifier type. Supports `name`, `description`, `ownerId`, `dateCreated`, `dateModified`, `clustered`, `eraCreated`, `databaseName`, `type`, `status`, `dbserverLogicalClusterId`, `timeMachineId`, `properties.version` (requires `detailed=true`), `tags.<tagName>`, with operators `!`, `=`, `>`/`<`/`>=`/`<=`, `*wildcard*`, and `&`/`|` grouping.
- `detailed` (optional): Load detailed information (boolean)
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
List all PostgreSQL databases in production
Show me databases created this week
Get detailed info for database 'sales-prod'
```

**Response:** Array of database objects with properties:
- `id`: Database UUID
- `name`: Database display name
- `databaseName`: Actual database name
- `type`: Database engine (postgres_database, oracle_database, etc.)
- `status`: Current status
- `clustered`: Whether database is clustered
- `dateCreated`: Creation timestamp
- `timeMachineId`: Associated time machine ID

### `get_database`
Get detailed information for a specific database.

**Parameters:**
- `databaseId` (required): Database identifier
- `valueType` (optional): Type of identifier - `id`, `name`
- `detailed` (optional): Load full details (boolean)
- `loadDbserverCluster` (optional): Include cluster info (boolean)
- `loadMetrics` (optional): Include storage capacity and usage metrics (boolean)

**Example Usage:**
```
Show details for database sales-prod
Get complete info for database ID abc123
```

### `provision_database`
Create a new database instance. Only `databaseType` and `name` are actually required — call this tool with just those (plus `createDbserver` and anything else already known) rather than researching profiles/servers/SLAs first: the tool discovers and suggests software/compute/network profiles, servers, and SLA options itself, returned for review before anything is provisioned.

**Parameters:**
- `databaseType` (required): Engine type - `postgres_database`, `mysql_database`, `oracle_database`, `sqlserver_database`, `mariadb_database`, `saphana_database`, `mongodb_database`
- `name` (required): Logical NDB entity name (metadata only) — independent from the physical database name(s) inside the engine, see `actionArguments` below
- `createDbserver` (optional): Whether to provision a new database server or use an existing one
- `clustered` (optional): Clustered deployment where supported (Oracle RAC, PostgreSQL cluster, SQL Server Always On/FCI, MySQL cluster)
- `nodeCount` / `nodes` (optional): Clustered deployment node configuration
- `nxClusterId` / `dbserverId` (optional): Target cluster or existing database server
- `softwareProfileId` / `softwareProfileVersionId` (optional): Software profile and version — suggested by the tool if omitted
- `computeProfileId` / `networkProfileId` / `dbParameterProfileId` (optional): Sizing, network and engine-tuning profiles — suggested by the tool if omitted
- `newDbServerTimeZone` (optional): Time zone for a newly created database server
- `databaseDescription` (optional): Database instance description
- `sshPublicKey` (optional): SSH public key for the new database server
- `autoTuneStagingDrive` (optional): Auto-tune staging drive sizing
- `timeMachineInfo` (optional): Time machine schedule/SLA configuration
- `actionArguments` (optional): Additional engine-specific configuration parameters, e.g. `database_names` for the physical database name(s) in the engine (comma-separated, independent from `name` — a single NDB entity can hold several physical databases). Each property's exact format constraint (`regex`) is returned in the tool's own `engineSpecific`/`missingParameters` response; the tool re-validates every value against it, and rejects any argument name not recognized for the current `databaseType`, before provisioning. The accepted names are engine-specific and not transferable between calls, even within the same conversation. For `sqlserver_database` with a new DB server VM (`createDbserver: true`), the tool also enforces the dependency between `authentication_mode`, `sql_user_name` and `sql_user_password` that NDB's own schema lists as independently optional but doesn't cross-validate: `mixed` requires both `sql_user_name` and `sql_user_password`; the default `windows` requires `sql_user_name` only. `sa_password` is rejected — no longer used by NDB, silently ignored rather than erroring. All of this is checked both at the preview step (`requiresUserValidation: true`, the default) and again right before provisioning
- `requiresUserValidation` (optional, default `true`): While true, returns suggested parameters for review instead of provisioning; must be explicitly set to `false` after the user approves every parameter to actually provision
- `testMode` (optional): Return the payload that would be sent to the API without provisioning anything, for previewing a request

**Example Usage:**
```
Provision a new PostgreSQL database named 'dev-analytics'
Create a MySQL database with compute profile 'medium'
```

### `register_database`
Register an existing database with NDB.

**Parameters:**
- `databaseType` (required): Database engine type
- `databaseName` (required): Name of existing database
- `vmIp` (required): Database server IP address
- `nxClusterId` (required): Target cluster UUID
- `actionArguments` (optional): Database connection and configuration details

**Example Usage:**
```
Register existing PostgreSQL database at 192.168.1.100
Add Oracle database 'legacy-system' to NDB management
```

### `update_database`
Update database properties like name, description, or tags.

**Parameters:**
- `databaseId` (required): Database UUID
- `name` (optional): New database name
- `description` (optional): New description
- `tags` (optional): Array of tag objects
- `resetName`, `resetDescription`, `resetTags` (optional, default `false`): Clear the corresponding field instead of setting a new value

**Example Usage:**
```
Rename database to 'sales-production'
Update database description and add environment tags
```

### `remove_database`
Remove a database from NDB management. `delete` and `remove` are mutually exclusive: `delete=true` removes the database from NDB AND physically deletes it from the dbserver, while `remove=true` removes it from NDB management only (the database stays on the dbserver).

**Parameters:**
- `databaseId` (required): Database UUID
- `delete` (optional, default `false`): Physically delete the database from NDB and the dbserver
- `remove` (optional, default `false`): Remove from NDB management only, keep the database on the dbserver
- `deleteTimeMachine` (optional, default `false`): Delete associated time machine
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually remove the database

**Example Usage:**
```
Safely remove database 'test-env' including time machine
Deregister database from NDB but keep it running on the server
```

### `restore_database`
Restore a database to a specific point in time or from a snapshot.

**Parameters:**
- `databaseId` (required): Database UUID
- `userPitrTimestamp` (optional): Point-in-time to restore to, ISO 8601 date-time (format `YYYY-MM-DD HH:mm:ss`, GMT)
- `snapshotId` (optional): Snapshot ID to restore from
- `actionArguments` (required): Array of `{name, value}`, where `name` is `sameLocation` (boolean, required) or `newLocationPath` (string, required when `sameLocation` is `false`)
- `requiresUserValidation` (optional, default `true`): While true, returns the restore parameters for review instead of executing; must be explicitly set to `false` after user confirmation to actually restore the database

**Example Usage:**
```
Restore database 'sales-prod' to yesterday at 14:00 GMT
Restore database from snapshot abc123 to the same location
```

### `extend_database_storage`
Add storage capacity to a database's data disk(s), without downtime. Additive and one-way — the added space cannot be shrunk back through this tool. Returns an asynchronous NDB operation — use `get_operation` to track completion.

**Note:** not in NDB's published API spec (`docs/apispec21011.json`) — exposed by the NDB GUI's "Extend Storage" action; behavior is inferred from a captured GUI request (`POST /databases/{id}/update/extend-storage`), not official documentation.

**Parameters:**
- `databaseId` (required): Database ID
- `dataStorageSizeGb` (required): Additional storage to add, in GB (on top of the current size, not the resulting total)
- `workingDir` (optional, default `/tmp`): Working directory on the database server used during the operation
- `preScriptCmd` / `postScriptCmd` (optional): Commands to run before/after extending storage
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually extend the database's storage

**Example Usage:**
```
Add 100GB of storage to database 'sales-prod'
Extend the data disk on database abc123 by 50GB
```

## Database Server Tools

### `list_dbservers`
Get list of all database servers.

**Parameters:**
- `valueType` / `value` (optional): Comma-separated attribute names to filter on — not a fixed identifier type. Supports `name`, `description`, `ipAddresses`, `fqdns`, `status`, `nxClusterId`, `databaseType`, `dbserverClusterId`, `databases`/`databases.<property>` (requires `loadDatabases=true`), `clones`/`clones.<property>` (requires `loadClones=true`), `properties.<name>` (e.g. `properties.application_version`), `tags.<tagName>`, with operators `!`, `=`, `>`/`<`/`>=`/`<=`, `*wildcard*`, and `&`/`|` grouping.
- `loadDatabases` (optional): Populate a `databases` field with the original (non-clone) databases hosted on each server (boolean)
- `loadClones` (optional): Populate a separate `clones` field with the clone databases hosted on each server (boolean)
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

`loadDatabases` and `loadClones` are independent — set both to see both, or just one if the request is unambiguously scoped to originals or clones only. They are never merged into a single list. If the request doesn't make the scope clear, confirm with the user before defaulting to one.

**Example Usage:**
```
List all database servers in cluster
Show servers with their databases
```

### `get_dbserver`
Get database server details.

**Parameters:**
- `dbserverId` (required): Database server ID or other identifier
- `valueType` (optional): Type of identifier - `id`, `ip`, `name`, `vm-cluster-name`, `vm-cluster-uuid`, `dbserver-cluster-id`, `nx-cluster-id`, `fqdn`
- `loadDatabases` (optional): Populate a `databases` field with the original (non-clone) databases hosted on this server (boolean)
- `loadClones` (optional): Populate a separate `clones` field with the clone databases hosted on this server (boolean)

**Example Usage:**
```
Show details for database server by IP
Get server configuration and hosted databases
```

### `register_dbserver`
Register an existing database server with NDB.

**Parameters:**
- `vmIp` (required): IP address of the database server VM
- `nxClusterUuid` (required): Nutanix cluster UUID
- `databaseType` (required): Database engine type
- `username` (required): Username for VM access
- `password` (required): Password for VM access
- `actionArguments` (optional): Additional configuration arguments

**Example Usage:**
```
Register database server at 192.168.1.50
Add existing Oracle server to NDB management
```

### `create_dbserver`
Create a new database server VM (without a database), from either a software profile or a time machine. Only `name` is actually required — call this tool with just the name (plus a software profile or time machine if already known) rather than researching profiles/servers first: the tool suggests the rest, similar to `provision_database`. Either a software profile or a time machine should end up being provided, one way or another, to create the VM.

**Parameters:**
- `name` (required): Database server VM name
- `databaseType` (optional): Engine type, same values as `provision_database`
- `nxClusterId` (optional): Target Nutanix cluster UUID — suggested by the tool if omitted
- `softwareProfileId` / `softwareProfileVersionId` (optional): Software profile and version to build the VM from
- `timeMachineId` (optional): Source time machine to build the VM from, as an alternative to a software profile
- `snapshotId` / `latestSnapshot` (optional, `latestSnapshot` default `true`): Which time machine snapshot to use, when `timeMachineId` is provided
- `computeProfileId` / `networkProfileId` (optional): Sizing and network profiles — suggested by the tool if omitted
- `newDbServerTimeZone` (optional)
- `actionArguments` (optional): Additional configuration arguments
- `requiresUserValidation` (optional, default `true`): While true, returns suggested parameters for review instead of creating the server; must be explicitly set to `false` after the user approves every parameter to actually provision
- `testMode` (optional): Return the payload that would be sent to the API without creating anything, for previewing a request

**Example Usage:**
```
Create a new database server VM on cluster 'prod-cluster' from software profile 'PostgreSQL 15'
Create a dbserver from time machine 'sales-prod-tm' using the latest snapshot
```

### `update_dbserver`
Update database server description or tags. Full replacement, not a merge: `tags`, when provided, replaces the existing tag list entirely — include every tag that should remain assigned, not just the ones being added or changed.

**Parameters:**
- `dbserverId` (required): Database server ID
- `description` (optional): New database server description
- `tags` (optional): Array of tag objects (`tagId`, `value`) — replaces the existing tag list entirely

**Example Usage:**
```
Update the description of database server 'sales-prod-01'
Set environment and owner tags on database server abc123
```

### `update_dbserver_credentials`
Update the OS-level access credentials (password and/or SSH keys) NDB uses to connect to a database server VM. Returns an asynchronous NDB operation, not the updated dbserver object — use `get_operation` to track completion.

**Parameters:**
- `dbserverId` (required): Database server ID
- `username` (optional): New OS username
- `password` (optional): New OS password
- `sshPrivateKey` (optional): New SSH private key
- `sshPublicKey` (optional): New SSH public key
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing (secrets are not echoed back); must be explicitly set to `false` after user confirmation to actually update the credentials

**Example Usage:**
```
Rotate the SSH key NDB uses for database server 'sales-prod-01'
Update the OS password NDB uses to manage dbserver abc123
```

### `scale_dbserver`
Vertically scale a database server (up or down) by applying a Compute Profile. Returns an asynchronous NDB operation, not the updated dbserver object — use `get_operation` to track completion. Use `list_profiles` with `type=Compute` to find candidate profile IDs.

**Parameters:**
- `dbserverId` (required): Database server ID
- `targetComputeProfileId` (required): ID of the Compute Profile to apply
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually scale the database server

**Example Usage:**
```
Scale up database server 'sales-prod-01' to the large compute profile
Scale down dbserver abc123 after the load test
```

### `delete_dbserver`
Deregister (and optionally delete) a database server from NDB.

**Parameters:**
- `dbserverId` (required): Database server ID
- `delete` (optional): Delete the dbserver VM from the cluster
- `remove` (optional): Clean up the dbserver from NDB
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually deregister the dbserver

**Example Usage:**
```
Deregister database server 'old-dbvm-01' from NDB
Delete database server VM and clean up its infrastructure
```

## Database Server Cluster Tools

### `list_dbserver_clusters`
Discover and inspect Database Server Clusters (DPCs) — clusters of DB Server VMs such as Oracle RAC, SQL Server Always On, or MongoDB sharded/replica sets. Distinct from `list_dbservers` (individual VMs) and `list_clusters`/`get_cluster` (physical Nutanix clusters). Typical entry point before `add_dbserver_cluster_nodes`/`remove_dbserver_cluster_nodes`, to resolve `dbserverClusterId` and inspect current member nodes.

Three modes depending on parameters: **by ID** (`dbserverClusterId` set — direct GET, most efficient), **by name** (`name` set, `dbserverClusterId` not set — full list fetched then filtered client-side, exact case-insensitive match, no dedicated by-name endpoint exists for `/dpcs`), or **full list** (neither set — `valueType`/`value`/`limit`/`offset` applied client-side).

**Parameters:**
- `dbserverClusterId` (optional): Exact cluster ID (mode 1)
- `name` (optional, ignored if `dbserverClusterId` set): Exact, case-insensitive cluster name (mode 2)
- `loadDatabases` / `loadClones` / `loadMetrics` / `detailed` / `anyStatus` (optional booleans): map to the NDB API's `load-databases`/`load-clones`/`load-metrics`/`detailed`/`any-status` flags. `detailed=true` is needed to populate `dbserverLogicalClusters[]`.
- `timeZone` (optional, default `"UTC"`)
- `valueType` / `value` (optional, mode 3 only): same comparator syntax as `list_dbservers` (`!`, `=`, `>`/`<`/`>=`/`<=`, `*wildcard*`, `&`/`|` grouping). Filtering is applied client-side since `GET /dpcs` only supports server-side filtering by internal `id`. The response keeps every field the API returns (only `tags`/`properties` are normalized), so `valueType`/`value` can filter on `status`, `databaseType`, nested paths like `dbservers.status`, etc. — not just the parameters named above.
- `limit` / `offset` (optional, mode 3 only)

**Important Notes:**
- `GET /dpcs/{id}/topology`, documented in NDB's OpenAPI spec as returning the same schema, was confirmed to return HTTP 404 against a real NDB 2.11 environment. This tool never calls it — it relies solely on `GET /dpcs` and `GET /dpcs/{id}`.
- The spec's `dbserverLogicalClusters[].primaryNodes`/`secondaryNodes` fields were confirmed empty/absent even with `detailed=true`. To identify the current primary node, use `dbserverLogicalClusters[].logicalDbservers[].primary` (boolean per node) or `dbserverLogicalClusters[].eaDbserverId` instead — both confirmed populated.

**Example Usage:**
```
List all Database Server Clusters
Find the Database Server Cluster named 'sales-aag-cluster'
Show clusters with a node currently down
```

### `add_dbserver_cluster_nodes`
Horizontally scale a Database Server Cluster by provisioning new DB Server VM(s) and joining them to it. Returns an asynchronous NDB operation — use `get_operation` to track completion.

**Parameters:**
- `dbserverClusterId` (required): Cluster to add nodes to — use `list_dbserver_clusters` to resolve it
- `dbservers` (required, at least one entry): `name` (required), `nxClusterId` (required, physical Nutanix cluster — see `list_clusters`), `ipInfos` (optional static IP), `logicalClusters` (optional in the schema, but effectively required whenever the target cluster already has logical clusters — see Important Notes; `{id, properties[]}` per entry, e.g. `failover_mode`/`availability_mode`/`readable_secondary` for SQL Server AAG, `failover_mode` for PostgreSQL)
- `vmWinLicenseKey` (optional): Windows license key, Windows engines only
- `postProvisionScript` (optional): script run after each new DB server is provisioned
- `vmDbserverAdminPassword` (optional): local Administrator/root password for the new VM(s); never logged or echoed back
- `requiresUserValidation` (optional, default `true`): while true, returns the operation details for review (password not echoed back); must be explicitly set to `false` after user confirmation to actually provision and add the node(s)

**Important Notes:**
- NDB's API documents `logicalClusters` as optional but rejects the call with HTTP 400 (`ERA-INP-0000001`) when it's omitted on a cluster that already has logical clusters — true for almost every real Database Server Cluster (confirmed live). This tool fetches the target cluster's current `dbserverLogicalClusters` before both preview and execution: with exactly one, it's auto-filled and reported back via `autoFilledLogicalClusters` in the preview response; with more than one, or an unknown id, the call fails immediately listing the valid id/name/type instead of a raw NDB 400.
- The OS user NDB uses to provision the new node (e.g. `postgres` vs. a custom user configured on the software profile, such as `pgadm`) is not exposed as a parameter anywhere in this endpoint's request schema — confirmed via live testing and OpenAPI spec inspection. If the cluster's software profile uses a non-default OS user, the join may fail on the NDB side (`su: user X does not exist`) with no way to override it from this tool; this is an NDB API/backend limitation, not a missing parameter here.

**Example Usage:**
```
Add a node to Database Server Cluster 'sales-aag-cluster' on Nutanix cluster 'prod-cluster'
Scale out the MongoDB shard cluster with a new secondary
```

### `remove_dbserver_cluster_nodes`
Horizontally scale down a Database Server Cluster by removing one or more of its DB Server VM nodes. Returns an asynchronous NDB operation — use `get_operation` to track completion.

**Parameters:**
- `dbserverClusterId` (required): Cluster to remove nodes from — use `list_dbserver_clusters` to resolve it
- `dbservers` (required, at least one entry): `id` (required), `removeDatabases` (optional, default `false` — also remove hosted databases from NDB management), `removeVm` (optional, default `false` — also physically delete the VM; requires `removeDatabases=true`, enforced locally before calling the API)
- `logicalClusterConfig` (optional): failover guidance if the node being removed might be the current primary — `logicalClusterId` (required), `preferredPrimaryId` (required, node to fail over to). Use `list_dbserver_clusters` with `detailed=true` and inspect `dbserverLogicalClusters[].logicalDbservers[].primary` or `eaDbserverId` to identify the current primary (the spec's `primaryNodes`/`secondaryNodes` fields are not populated — see `list_dbserver_clusters` notes)
- `requiresUserValidation` (optional, default `true`): while true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually remove the node(s)

**Example Usage:**
```
Remove node 'sales-aag-cluster-3' from its Database Server Cluster, keeping the VM
Remove a failed node and delete its VM, failing over to the secondary
```

### `update_dbserver_cluster`
Update a Database Server Cluster's name, description, and/or tags. Partial update: fields you omit are left unchanged.

**Parameters:**
- `dbserverClusterId` (required): Database Server Cluster ID
- `name` / `description` (optional): New values
- `tags` (optional): Array of tag objects (`tagId`, `value`) — replaces the existing tag list entirely when provided
- `resetName` / `resetDescription` / `resetTags` (optional, default `false`): Explicitly clear the corresponding field to empty, instead of leaving it unchanged when the field is omitted

**Important Notes:**
- Tags, when provided, replace the existing tag list entirely (full replace, no merge)
- This is a mutating call not empirically re-verified live (unlike this server's read tools) — the resetX/name/description/tags interaction reflects NDB's OpenAPI spec as documented

**Example Usage:**
```
Rename Database Server Cluster 'old-name' to 'sales-aag-cluster'
Clear the description on Database Server Cluster abc123
```

### `delete_dbserver_cluster`
Deregister (and optionally delete) a Database Server Cluster from NDB. `delete`/`remove` behave identically to `delete_dbserver`'s flags of the same name, just applied across every member VM of the cluster instead of a single VM.

**Parameters:**
- `dbserverClusterId` (required): Database Server Cluster ID
- `delete` (optional): Physically delete the cluster's member VM(s) and their storage from the infrastructure. Mutually exclusive with `remove`.
- `remove` (optional): Unregister the cluster and its member VM(s) from NDB only; the VM(s) are left running untouched in the underlying infrastructure (e.g. AHV). Mutually exclusive with `delete`.
- `forced` (optional): Undocumented in NDB's spec — believed to bypass certain pre-deregistration checks; use with caution
- `requiresUserValidation` (optional, default `true`): while true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually deregister the cluster

**Important Notes:**
- NDB's `DeregisterDBServerClusterModel` has an additional nested per-member-VM `dbservers: {delete, remove}` pair beyond the top-level flags. This tool mirrors the top-level `delete`/`remove` into that nested pair, matching `delete_dbserver`'s semantics applied per member VM: `remove` unregisters each VM from NDB only (it stays in the underlying infrastructure); `delete` physically deletes each VM and its storage.

**Example Usage:**
```
Deregister Database Server Cluster 'old-cluster' from NDB, keeping the VMs
Delete Database Server Cluster abc123 and its member VMs
```

## Clone Tools

### `list_clones`
List all database clones.

**Parameters:**
- `valueType` / `value` (optional): Comma-separated attribute names to filter on — not a fixed identifier type. Supports `id`, `name`, `description`, `ownerId`, `dateCreated`, `dateModified`, `databaseName`, `type`, `status`, `dbserverLogicalClusterId`, `timeMachineId`, `parentTimeMachineId`, `timeZone`, `tags.<tagName>`, with operators `!`, `=`, `>`/`<`/`>=`/`<=`, `*wildcard*`, and `&`/`|` grouping. Engine/software version isn't in this object — use `get_clone` with `detailed=true`, or `list_dbservers` with `properties.application_version`.
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
List all clones created this month
Show test environment clones
```

### `get_clone`
Get detailed information for a specific clone.

**Parameters:**
- `cloneId` (required): Clone identifier
- `valueType` (optional): Type of identifier - `id`, `name`, `database-name`
- `detailed` (optional): Load full details (boolean)

**Example Usage:**
```
Show details for clone 'test-branch-1'
Get clone status and configuration
```

### `create_clone`
Create a new database clone from a time machine.

**Parameters:**
- `timeMachineId` (required): Source time machine UUID
- `name` (required): Clone name
- `description` (optional): Clone description
- `snapshotId` (optional): Specific snapshot to clone from
- `latestSnapshot` (optional, default `false`): Use the latest available snapshot instead of a specific `snapshotId`
- `createDbserver` (optional): Create new database server for clone (boolean)
- `clustered` (optional, default `false`): Create a clustered clone deployment where supported
- `nxClusterId` (optional): Target Nutanix cluster ID
- `dbserverId` / `dbserverClusterId` / `dbserverLogicalClusterId` (optional): Existing database server or cluster to host the clone (when not creating a new one)
- `nodeCount` / `nodes` (optional): Clustered clone node configuration
- `computeProfileId` (optional): Compute profile ID
- `networkProfileId` (optional): Network profile ID
- `databaseParameterProfileId` (optional): Database parameter profile ID
- `tags` (optional): Array of tag objects
- `lcmConfig` (optional): Lifecycle management configuration
- `actionArguments` (optional): Clone-specific engine configuration parameters. Each property's exact format constraint (`regex`) is returned in the tool's own `engineSpecific`/`missingParameters` response; the tool re-validates every value against it, and rejects any argument name not recognized for the source time machine's engine, before cloning. The accepted names are engine-specific and not transferable between calls, even within the same conversation. For `sqlserver_database` with a new DB server VM, the same `authentication_mode`/`sql_user_name`/`sql_user_password` dependency and `sa_password` rejection described under `provision_database` applies. Checked both at the preview step (`requiresUserValidation: true`, the default) and again right before cloning
- `requiresUserValidation` (optional, default `true`): While true, returns suggested parameters for review instead of executing; must be explicitly set to `false` after user confirmation to actually create the clone
- `testMode` (optional): Return the payload that would be sent to the API without cloning anything, for previewing a request

**Example Usage:**
```
Create clone 'dev-test' from production database
Clone database to specific timestamp for debugging
```

### `refresh_clone`
Refresh a clone with latest data from source.

**Parameters:**
- `cloneId` (required): Clone ID
- `snapshotId` (optional): Specific snapshot to refresh from
- `latestSnapshot` (optional): Use latest available snapshot (boolean)

**Example Usage:**
```
Refresh test clone with latest production data
Update clone to yesterday's snapshot
```

### `update_clone`
Update clone properties like name, description, or tags.

**Parameters:**
- `cloneId` (required): Clone UUID
- `name` (optional): New clone name
- `description` (optional): New description
- `tags` (optional): Array of tag objects
- `resetName`, `resetDescription`, `resetTags` (optional, default `false`): Clear the corresponding field instead of setting a new value

**Example Usage:**
```
Rename clone to 'dev-test-v2'
Update clone description and add environment tags
```

### `delete_clone`
Delete/deregister a clone.

**Parameters:**
- `cloneId` (required): Clone ID
- `delete` (optional): Delete the clone database (boolean)
- `remove` (optional): Remove clone infrastructure (boolean)
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually delete/deregister the clone

**Example Usage:**
```
Remove test clone completely
Soft delete clone but keep snapshots
```

## Time Machine Tools

### `list_time_machines`
Get list of all time machines.

**Parameters:**
- `valueType` / `value` (optional): Comma-separated attribute names to filter on — not a fixed identifier type. Supports `status`, `type`, `databaseId`, `slaId`, `scheduleId`, `ownerId`, `dateCreated`, `dateModified`, `zeroSla`, `slaSet`, `continuousRecoveryEnabled`, `properties` (count) / `properties.<name>` (looks up a property by exact name, e.g. `properties.CLONE_COUNT` — not a wildcard search over property names), `tags.<tagName>`, with operators `!`, `=`, `>`/`<`/`>=`/`<=`, `*wildcard*`, and `&`/`|` grouping.
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
List all time machines for production databases
Show time machines with associated clones
```

### `get_time_machine`
Get time machine details.

**Parameters:**
- `timeMachineId` (required): Time machine ID or name
- `valueType` (optional): Type of identifier - `id`, `name`
- `detailed` (optional): Load entities with entire details (boolean)

**Example Usage:**
```
Show time machine details for 'sales-prod-tm'
Get recovery capability for time machine
```

### `get_time_machine_capability`
Get recovery capability of a time machine.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `timeZone` (optional): Time zone for timestamps (default: UTC)
- `loadHealth` (optional): Include health information (boolean)

**Example Usage:**
```
Check recovery options for production database
Show available restore points for last 7 days
```

### `pause_time_machine`
Pause a time machine.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `forced` (optional): Force pause operation (boolean)
- `reason` (optional): Reason for pausing

**Example Usage:**
```
Pause time machine for maintenance window
Temporarily stop backups for database migration
```

### `resume_time_machine`
Resume a paused time machine.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `resetCapability` (optional): Reset capability after resume (boolean)

**Example Usage:**
```
Resume time machine after maintenance
Restart backups and reset capability timeline
```

### `trigger_log_catchup`
Trigger an on-demand log catchup for a time machine, pulling the latest transaction logs from the source database ahead of the regular schedule. Useful right before a clone/restore from the latest point, or to force a catchup when the scheduled one appears delayed. Each call starts a new, independent operation — not idempotent.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `forRestore` (optional, default `false`): Whether this catchup is part of a restore workflow
- `actionArguments` (optional): Array of `{name, value}` engine-specific arguments — defaults to the standard `switch_log` action when omitted

**Example Usage:**
```
Force a log catchup on time machine before cloning the latest data
Trigger log catchup ahead of a PITR restore
```

### `update_time_machine`
Update a time machine's name, description, SLA, schedule, or tags. Changing the SLA away from `NONE` is safe (manual snapshots kept, automated ones start under the new SLA); going from an active SLA back to `NONE` deletes the accumulated automated snapshots/logs (manual snapshots are unaffected).

**Parameters:**
- `timemachine_id` (required): Time machine UUID
- `name`, `description`, `slaId`, `schedule`, `tags`, `scheduleId` (optional): New values. `schedule` should be provided when changing the SLA away from `NONE`, since no schedule exists yet in that state.
- `resetName`, `resetDescription` (optional, default `false`): Set to `true` to apply the corresponding new `name`/`description`
- `resetSla`, `resetSchedule` (optional, default `false`): Applied automatically when `slaId`/`schedule` are provided; only set manually to reset to default without a new value

**Example Usage:**
```
Rename time machine 'sales-prod-tm' to 'sales-production-tm'
Change the SLA of time machine 'dev-tm' to 'NONE' (warn about loss of automated snapshots/logs first)
```

### `add_authorized_server`
Authorize database servers to host clones created from a time machine.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `dbserverIds` (required): Array of database server IDs to authorize

**Example Usage:**
```
Authorize dbserver 'clone-target-01' to host clones from time machine 'sales-prod-tm'
```

### `get_authorized_server`
List database servers currently authorized to host clones for a time machine.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `usable` (optional, default `false`): Only return servers currently usable for a clone

**Example Usage:**
```
Show authorized clone targets for time machine 'sales-prod-tm'
```

### `get_time_machine_access`
List Nutanix clusters that have access to a time machine, with their SLA policies.

**Parameters:**
- `timeMachineId` (required): Time machine ID

**Example Usage:**
```
Which clusters have access to time machine 'sales-prod-tm'?
```

### `grant_time_machine_access`
Grant another Nutanix cluster access to a time machine, using an SLA that cannot exceed the source time machine's SLA.

**Parameters:**
- `timeMachineId` (required): Time machine ID
- `nxClusterId` (required): Target Nutanix cluster ID
- `slaId` (required): SLA policy ID for the target cluster

**Example Usage:**
```
Grant cluster 'ntnx-dr' access to time machine 'sales-prod-tm' with the same SLA
```

### `get_tms_health_summary`
Get a Data Protection status overview across all time machines: protected vs. unprotected databases, and critical time machines with failed backups.

**Parameters:** None

**Example Usage:**
```
Show overall data protection health across all time machines
Which time machines are in a critical backup state?
```

### `get_backup_health`
Get synthetic backup health for a specific time machine, per cluster.

**Parameters:**
- `timeMachineId` (required): Time machine ID

**Example Usage:**
```
Check backup health for time machine 'sales-prod-tm' across all clusters
```

## Snapshot Tools

### `list_snapshots`
List all snapshots across time machines.

**Parameters:**
- `valueType` / `value` (optional): Comma-separated filter fields, mixing two kinds transparently — native API filters (`type`, `status`, `protection-domain-id`, `database-node`, `snapshot-id`, `time-machine`, `latest`) and local filters applied after fetching (`name`, `description`, `ownerId`, `dateCreated`, `dateModified`, `timeMachineId`, `tags.<tagName>`, etc.)
- `databaseIds` (optional): Comma-separated database IDs
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
List all snapshots from last week
Show failed snapshots that need attention
```

### `get_snapshot`
Get detailed information for a specific snapshot.

**Parameters:**
- `snapshotId` (required): Snapshot UUID
- `timeZone` (optional): Time zone for timestamps (default: UTC)

**Example Usage:**
```
Show snapshot details and file list
Check snapshot replication status
```

### `take_snapshot`
Take an on-demand snapshot.

**Parameters:**
- `timeMachineId` (required): Time machine UUID
- `name` (optional): Snapshot name
- `expireInDays` (optional): Snapshot expiry in days

**Example Usage:**
```
Take snapshot before major deployment
Create named snapshot 'pre-migration-backup'
```

### `delete_snapshot`
Delete a specific snapshot.

**Parameters:**
- `snapshotId` (required): Snapshot UUID
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually delete the snapshot

**Example Usage:**
```
Remove old test snapshots to free space
Delete corrupted snapshot
```

### `replicate_snapshot`
Replicate a snapshot to one or more Nutanix clusters for distributed data protection and disaster recovery.

**Parameters:**
- `timeMachineId` (required): Time machine containing the snapshot
- `snapshotId` (required): Snapshot ID to replicate
- `nxClusterIds` (required): Array of target Nutanix cluster IDs

**Example Usage:**
```
Replicate snapshot abc123 to the DR cluster
```

## Infrastructure Tools

### `list_clusters`
List all Nutanix clusters, with reduced fields (id, name, uniqueName, ipAddresses, fqdns, description, cloudType, dateCreated, dateModified, ownerId, status, version, hypervisorType, hypervisorVersion).

**Parameters:**
- `valueType` / `value` (optional): Comma-separated attribute names to filter on — supports all returned fields, including array length (e.g. `ipAddresses`, `fqdns`), with operators `!`, `=`, `>`/`<`/`>=`/`<=` (numbers, dotted versions, dates YYYY-MM-DD), `*wildcard*`, and `&`/`|` grouping.
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
Show all available clusters
List clusters with a name containing 'prod'
List clusters running AOS 6.5 or higher
```

### `get_cluster`
Get cluster details by ID.

**Parameters:**
- `clusterId` (required): Cluster ID

**Example Usage:**
```
Show details for cluster 'prod-cluster-1'
Get cluster capacity and configuration
```

### `get_cluster_by_name`
Get cluster details by name.

**Parameters:**
- `clusterName` (required): Cluster name

**Example Usage:**
```
Show details for cluster named 'prod-cluster-1'
```

### `list_profiles`
List all profiles (software, compute, network, database parameter, Windows domain).

**Parameters:**
- `engine` (optional): Filter by database engine
- `type` (optional): Profile type - `Software`, `Compute`, `Network`, `Database_Parameter`, `WindowsDomain`
- `valueType` / `value` (optional): Advanced comma-separated filtering on returned fields, including version properties (e.g. `versions.published`)
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
List all PostgreSQL software profiles
Show available compute profiles
```

### `get_profile`
Get full profile details by ID or name.

**Parameters:**
- `profileId` (required): Profile ID or name
- `byName` (optional, default `false`): Search by name instead of ID
- `engine` (optional, required when searching by name): Database engine
- `type` (optional, required when searching by name): Profile type

**Example Usage:**
```
Show full details for compute profile 'medium'
Get the PostgreSQL software profile named 'PostgreSQL 15'
```

### `list_slas`
List all SLA policies.

**Example Usage:**
```
Show backup retention policies
List all available SLA templates
```

### `get_sla`
Get SLA details by ID or name.

**Parameters:**
- `slaId` (required): SLA ID or name
- `byName` (optional): Whether to search by name instead of ID (boolean)

**Example Usage:**
```
Show details for SLA policy 'production-backup'
Get retention settings for specific SLA
```

### `list_operations`
List recent NDB operations.

**Parameters:**
- `days` (optional): Number of days to look back
- `entityId` / `entityName` / `entityType` (optional): Filter by the affected entity
- `status` (optional): Filter by operation status
- `type` (optional): Filter by operation type
- `dbserverId` (optional): Filter by database server ID
- `ip` (optional): Filter by IP address
- `clientId` (optional): Filter by client ID
- `operationId` (optional): Filter by operation ID
- `hideSubops` (optional): Hide sub-operations (boolean)
- `systemTriggered` / `userTriggered` / `scheduled` (optional): Filter by what triggered the operation (boolean)
- `eraServer` (optional): Filter by era server (boolean)
- `dateSubmitted` / `fromTime` / `toTime` / `timestamp` (optional): Date/time filters
- `timeZone` (optional): Time zone for timestamps (default: UTC)
- `descending` (optional): Sort descending (boolean)
- `limit` (optional): Maximum number of results to return. Sent directly to the NDB API (native filter, unlike the post-fetch `limit` on other `list_*` tools)

**Example Usage:**
```
Show failed operations from last 24 hours
List all operations for specific database
```

### `get_operation`
Get detailed information for a specific operation.

**Parameters:**
- `operationId` (required): Operation UUID
- `timeZone` (optional): Time zone for timestamps (default: UTC)

**Example Usage:**
```
Check status of database provisioning operation
Get error details for failed clone operation
```

### `list_alerts`
Get list of all alerts.

**Parameters:**
- `resolved` (optional): Filter by resolution status
- `timeInterval` (optional): Time interval filter
- `valueType` / `value` (optional): Comma-separated filter on returned fields (`status`, `severity`, `type`, `entityType`, `entityId`, `entityName`, `dateCreated`, `resolved`, `acknowledged`, etc.)
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
Show unresolved alerts
List all alerts from last week
```

### `get_alert`
Get alert details by ID.

**Parameters:**
- `alertId` (required): Alert ID

**Example Usage:**
```
Show details for critical alert
Get alert resolution history
```

### `update_alert`
Resolve and/or acknowledge one or more alerts. The same resolved/acknowledged state is applied to every alert ID provided.

**Parameters:**
- `alertIds` (required): One or more alert IDs to update
- `resolved` (optional): Mark the alert(s) as resolved — `resetResolved` is applied automatically when this is provided
- `resetResolved` (optional, default `false`): Applied automatically when `resolved` is provided. Only set manually to reset the resolved state to its default without providing `resolved`
- `acknowledged` (optional): Mark the alert(s) as acknowledged — `resetAcknowledged` is applied automatically when this is provided
- `resetAcknowledged` (optional, default `false`): Applied automatically when `acknowledged` is provided. Only set manually to reset the acknowledged state to its default without providing `acknowledged`

**Example Usage:**
```
Acknowledge alert abc123
Resolve alerts abc123 and def456 after fixing the underlying issue
```

## User Management Tools

### `list_users`
List all NDB users, with optional filtering.

**Parameters:**
- `valueType` / `value` (optional): Comma-separated filter on `username`, `email`, `isExternalAuth`, `passwordExpired`
- `limit` (optional): Maximum number of results to return, applied after filtering. Omit to return all matches.
- `offset` (optional, default `0`): Number of results to skip before applying `limit`

**Example Usage:**
```
List all NDB users with expired passwords
Show users authenticated via Active Directory
```

### `get_user`
Get user details by ID.

**Parameters:**
- `userId` (required): User ID

**Example Usage:**
```
Show details for user ID abc123
```

### `list_roles`
List all NDB roles and their privileges.

**Parameters:** None

**Example Usage:**
```
List all available NDB roles
```

### `get_current_user`
Get the currently authenticated NDB user (based on the configured credentials or token).

**Parameters:** None

**Example Usage:**
```
Who am I authenticated as?
Show my current NDB user and roles
```

## Tag Management Tools

Tags must already exist in NDB before being assigned to a database, clone, time machine, or database server.

### `list_tags`
List all tags, optionally filtered by entity type, ID, or name.

**Parameters:**
- `entityType` (optional): `DATABASE`, `TIME_MACHINE`, `CLONE`, `DATABASE_SERVER`
- `id` (optional): Filter by tag ID
- `name` (optional): Filter by tag name

**Example Usage:**
```
List all tags available for databases
Find the tag named 'Environment'
```

### `create_tag`
Create a new tag.

**Parameters:**
- `name` (required): Tag name
- `entityType` (required): `DATABASE`, `TIME_MACHINE`, `CLONE`, `DATABASE_SERVER`
- `description` (optional)
- `required` (optional, default `false`): Whether the tag is mandatory for that entity type
- `status` (optional, default `ENABLED`): `ENABLED` or `DEPRECATED`

**Example Usage:**
```
Create a required tag 'CostCenter' for databases
Create an optional 'Environment' tag for clones
```

### `update_tag`
Update an existing tag's name, owner, description, requirement, or status.

**Parameters:**
- `id` (required): Tag ID
- `name` (required): New tag name
- `owner` (required): Owner user ID
- `description`, `required`, `status` (optional)

**Example Usage:**
```
Deprecate the 'legacy-env' tag
Rename tag abc123 to 'BusinessUnit'
```

### `delete_tag`
Delete a tag. The tag must not be assigned to any entity.

**Parameters:**
- `id` (required): Tag ID
- `requiresUserValidation` (optional, default `true`): While true, returns the operation details for review instead of executing; must be explicitly set to `false` after user confirmation to actually delete the tag

**Example Usage:**
```
Delete the unused 'temp-tag' tag
```

## Response Formats

### Success Response
```json
{
  \"success\": true,
  \"data\": {
    // Tool-specific response data
  },
  \"message\": \"Operation completed successfully\"
}
```

### Error Response
```json
{
  \"success\": false,
  \"error\": {
    \"code\": \"ERROR_CODE\",
    \"message\": \"Human-readable error message\",
    \"details\": {
      // Additional error context
    }
  }
}
```

## Error Codes

| Code | Description |
|------|-------------|
| `AUTHENTICATION_FAILED` | Invalid credentials or token expired |
| `AUTHORIZATION_DENIED` | Insufficient permissions |
| `RESOURCE_NOT_FOUND` | Requested resource doesn't exist |
| `INVALID_PARAMETERS` | Missing or invalid parameters |
| `OPERATION_FAILED` | NDB operation failed |
| `NETWORK_ERROR` | Connection or network issue |
| `TIMEOUT_ERROR` | Operation timed out |
| `INTERNAL_ERROR` | Server or parsing error |

## Rate Limiting

The NDB MCP Server implements automatic retry with exponential backoff for failed requests. Default settings:
- Initial retry delay: 1 second
- Maximum retries: 3
- Backoff multiplier: 2

## Best Practices

### Performance
- Use `detailed=false` for list operations when full details aren't needed
- Implement pagination for large result sets
- Cache cluster and profile information

### Security
- Store credentials in environment variables, never in code
- Use SSL/TLS verification in production
- Rotate passwords regularly
- Monitor for unauthorized access

### Error Handling
- Always check operation status for async operations
- Implement proper timeout handling
- Log errors with sufficient context for debugging
- Provide meaningful error messages to users

### Natural Language Usage
The MCP server is designed for natural language interactions:

```
✅ Good: \"Create a PostgreSQL clone from production for testing\"
✅ Good: \"Show me all failed operations from yesterday\"
✅ Good: \"Pause the time machine for maintenance\"

❌ Avoid: Complex technical parameters in natural language
❌ Avoid: Multiple operations in single request
```

## Troubleshooting

### Common Issues
1. **Authentication failures**: Check environment variables and NDB connectivity
2. **Permission errors**: Verify user has required NDB privileges
3. **Network timeouts**: Increase timeout or check network connectivity
4. **Resource conflicts**: Ensure resources aren't in use by other operations

### Debug Mode
Enable debug logging by setting:
```bash
DEBUG=ndb-mcp-server:*
```

## Storage Consumption & Monitoring Tools

These tools provide storage capacity planning, consumption tracking, and trend analysis for time machines, databases, clones, and clusters.

### `get_storage_overview`
Get complete storage consumption overview across the entire NDB environment.

**Parameters:** None

**Response:** Aggregated storage metrics including:
- Total storage used and available
- Breakdown by entity type (Time Machines, Databases, Clones)
- Storage distribution across clusters and object stores
- Historical trend data for capacity planning

**Use Cases:**
- Overall capacity planning across entire NDB
- Identify storage hotspots
- Plan storage expansion needs
- Monitor total data protection footprint

**Example Usage:**
```
Get total storage consumption across NDB
Show me overall storage breakdown by cluster
```

### `get_tms_storage_overview`
Get Time Machine storage consumption overview across clusters and object stores.

**Parameters:**
- `viewType` (optional): View type for grouping - TOPTMS (top Time Machines) or CLUSTERS (default, group by cluster)

**Response:** Array of Time Machine storage metrics including:
- Time Machine name and ID
- Snapshots storage consumption
- Log backup storage consumption
- Storage distribution by cluster or object store
- Associated databases count and protection status

**Use Cases:**
- Compare storage consumption across Time Machines
- Identify high-consumption Time Machines
- Plan SLA and backup policies based on storage
- Monitor Time Machine storage trends

**Example Usage:**
```
List Time Machine storage by cluster
Show me top Time Machines by storage consumption
```

### `get_tms_consumption`
Get detailed Time Machine storage consumption breakdown.

**Parameters:**
- `timeMachineId` (required): The Time Machine ID

**Response:** Storage consumption details including:
- Snapshot storage consumption and count
- Log backup storage consumption and count
- Storage distribution across clusters
- Object store usage (if configured)
- Retention and expiration details

**Use Cases:**
- Analyze snapshot vs log backup usage
- Identify cost optimization opportunities
- Plan backup retention policies
- Monitor storage growth patterns

**Example Usage:**
```
Show me storage breakdown for Time Machine 'prod-db-tm'
Get consumption details for time machine ID 12345
```

### `get_tms_storage_trend`
Get historical and forecasted storage trend for a Time Machine on a specific cluster.

**Parameters:**
- `timeMachineId` (required): The Time Machine ID
- `clusterId` (required): The cluster ID hosting the Time Machine
- `trendEntity` (optional): Metric type - SNAPSHOT (default) or LOG_BACKUP
- `limitDays` (optional): Number of days for historical data (default: 30, min: 15 for forecasts)

**Response:** Trend analysis including:
- Historical storage usage data points
- Future trend forecast (if limit >= 15 days)
- Growth rate and trajectory
- Projected storage needs
- Anomalies and consumption spikes

**Use Cases:**
- Forecast storage capacity needs
- Identify rapid storage growth
- Plan storage expansion timeline
- Compare snapshot vs log backup growth rates

**Example Usage:**
```
Forecast storage needs for Time Machine 'prod-db' on cluster 'ntnx-prod'
Show me 60 days of storage trends with forecast
```

### `get_cluster_storage_trend`
Get cluster-wide storage consumption trend and forecast.

**Parameters:**
- `clusterId` (required): The cluster ID
- `limitDays` (optional): Number of days for historical data (default: 30, min: 15 for forecasts)

**Response:** Cluster-wide trend analysis including:
- Historical storage usage for all Time Machines
- Aggregated storage trend
- Future projection and growth rate
- Peak and average consumption metrics
- Breakdown by Time Machine

**Use Cases:**
- Monitor cluster-wide storage trends
- Plan storage expansion for entire cluster
- Identify which clusters have highest growth
- Forecast storage availability

**Example Usage:**
```
Show me storage trends for cluster 'ntnx-prod' with 60-day forecast
Get cluster storage consumption and growth rate
```

### `get_source_storage_trend`
Get storage consumption trend for a specific database.

**Parameters:**
- `sourceId` (required): The source (database) ID
- `limitDays` (optional): Number of days for historical data (default: 30, min: 15 for forecasts)

**Response:** Per-database trend analysis including:
- Historical storage usage (snapshots and log backups)
- Growth trend and rate
- Future capacity forecast
- Peak usage metrics
- Cleanup recommendations (if available)

**Use Cases:**
- Monitor individual database storage growth
- Identify databases with rapid growth
- Plan backup strategies per database
- Chargeback analysis by database
- Identify candidates for archival

**Example Usage:**
```
Show me storage growth for database 'sales_prod'
Get trend forecast for source ID 12345
```

### `get_clone_storage_trend`
Get storage consumption trend for a specific clone.

**Parameters:**
- `cloneId` (required): The clone ID
- `limitDays` (optional): Number of days for historical data (default: 30, min: 15 for forecasts)

**Response:** Clone-specific trend analysis including:
- Clone storage usage history
- Current storage size
- Growth since clone creation
- Estimated lifecycle storage costs
- Cleanup/refresh recommendations

**Use Cases:**
- Track clone storage consumption over time
- Identify expired/unused clones consuming storage
- Plan clone refresh or deletion
- Monitor short-lived vs persistent clones
- Cost allocation for temporary environments

**Example Usage:**
```
Show me storage trend for clone 'test-db-clone-v1'
Get usage history and cleanup recommendations for clone ID 54321
```

## Storage Monitoring Workflows

### Capacity Planning Workflow
1. `get_storage_overview()` → Identify overall trends
2. `get_cluster_storage_trend(clusterId)` → Focus on specific cluster
3. `get_tms_storage_trend(timeMachineId, clusterId)` → Detailed Time Machine analysis
4. Plan storage expansion based on forecasted growth

### Cost Analysis by Database
1. `list_databases(detailed=true)` → Get all databases
2. `get_source_storage_trend(sourceId)` → Analyze per-database growth
3. Identify high-consumption databases for optimization

### Clone Lifecycle Management
1. `list_clones()` → Get all active clones
2. `get_clone_storage_trend(cloneId)` → Check storage growth
3. Recommend deletion for expired or oversized clones

