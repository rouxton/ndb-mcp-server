# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

### Security
- Node.js runtime requirement raised to the releases patched by the October 21, 2026 Node.js security release (CVE-2026-111497 Brotli decoder RCE, CVE-2026-105483/-106069/-106072 TLS hostname verification bypasses, CVE-2026-105481 keep-alive response mismatch, and others): `engines.node` is now `^22.23.4 || ^24.22.1 || >=26.12.1` (was `>=18.0.0`). Node.js 18 and 20 are end-of-life and no longer supported. Added `.nvmrc` (24 LTS); `setup.sh`/`setup.ps1` enforce the new minimums; the server warns on stderr at startup when running on a vulnerable runtime.
- The NDB API client now sends `Accept-Encoding: gzip, deflate`, so the server never asks for Brotli-compressed responses (defense in depth for CVE-2026-111497, relevant when `NDB_VERIFY_SSL=false`).
- Dependency updates clearing all `npm audit` findings: `@modelcontextprotocol/sdk` 1.32.2, `axios` 1.20.0 (prototype-pollution gadgets), `follow-redirects` 1.16.2 (credential headers leaking on cross-origin redirects), plus transitive `proxy-addr`, `ip-address`, `fast-uri`, `body-parser`, `qs`, `hono`, `@hono/node-server`.
- Migrated from Zod 3 to Zod 4 (`^4.6.7`, GHSA-mrhx-c7xc-m3w5 memory exhaustion; no fixed 3.x release). No change to tool inputs: advertised JSON schemas are identical except that nested objects no longer carry `additionalProperties: false` (unknown keys are still stripped at parse time, as before). `.default({})` on `yearlySchedule` became `.prefault({})` to keep the NDB schedule workaround below intact, and UUID checks use `z.guid()` to stay as lenient as Zod 3's `.uuid()`.

### Fixed
- `add_dbserver_cluster_nodes` now proactively fetches the target Database Server Cluster's existing `dbserverLogicalClusters` before preview and execution, instead of letting a missing `logicalClusters` surface as a raw NDB 400 (`ERA-INP-0000001`, confirmed live: the field is documented as optional but is rejected when omitted on any cluster that already has logical clusters — Patroni, Always On AG, RAC, sharded set, etc., i.e. almost always). When the cluster has exactly one logical cluster, it's now auto-filled and reported back via `autoFilledLogicalClusters` in the preview; when ambiguous (more than one) or an unknown id is given, the call now fails immediately with the valid id/name/type instead of requiring a separate `list_dbserver_clusters` call to recover. `logicalClusters[].id`/`.properties` also tightened from a free-form `z.record(z.any())` to a typed shape.
- Workaround for a confirmed NDB bug: restoring a snapshot fails when a time machine's schedule has every sub-schedule set to `enabled:false` (NDB can't stop a time machine it considers to have no schedule). `yearlySchedule` now defaults to an enabled entry (`{enabled: true, month: "December", dayOfMonth: 31}`) whenever a caller's `schedule` omits it — whether the whole `yearlySchedule` key is missing or just its `enabled` field — in both `provision_database`'s `timeMachineInfo.schedule` and `update_time_machine`'s `schedule` (they share the same underlying schema). Applied as a general default rather than scoped to SLA=None, since an SLA without yearly retention configured won't act on it anyway. Callers that explicitly set `yearlySchedule`/`enabled` are never overridden. Temporary — remove once NDB fixes the underlying bug.
- SQL Server `actionArguments` for `provision_database`/`create_clone` now enforce the implicit dependency between `authentication_mode`, `sql_user_name` and `sql_user_password` that NDB's own input-file schema lists all three as individually optional but doesn't cross-validate: `authentication_mode: mixed` now requires both `sql_user_name` and `sql_user_password`; the default (`windows`) requires `sql_user_name` only. `sa_password` is now rejected outright — confirmed via live provisioning attempts to no longer have any effect in current NDB versions, so it was failing silently instead of erroring. Only applies when creating a new DB server VM (these properties don't exist in NDB's schema when attaching to an existing server).
- `actionArguments` validation (unknown names, regex mismatches, the SQL Server dependency above) now also runs during the preview step (`requiresUserValidation: true`, the default) instead of only at execution. Previously a caller following the standard two-phase flow — preview, then re-call with `requiresUserValidation: false` — would only discover an invalid `actionArguments` set after actually attempting to provision/clone, or by separately using `testMode`.

### Changed
- `testMode` (previously `provision_database`-only) is now also available on `create_clone` and `create_dbserver`, for the same purpose: return the payload that would be sent to the API without executing anything.

### Added
- `update_dbserver_cluster` (name/description/tags, partial update) / `delete_dbserver_cluster` (deregister, optionally deleting member VMs — `delete`/`remove` confirmed to behave identically to `delete_dbserver`'s flags of the same name, applied across every member VM) tools — CRUD on Database Server Clusters, excluding provisioning/registration (out of scope for now)
- `list_dbserver_clusters` tool (discovery/detail for Database Server Clusters — by ID, by name, or full list) + `add_dbserver_cluster_nodes` / `remove_dbserver_cluster_nodes` tools (horizontal scaling of Database Server Clusters — NDB 2.11)
- `update_clone` tool (mirrors `update_database`/`update_dbserver`)
- `update_dbserver_credentials` tool (rotate the OS username/password or SSH key pair NDB uses to access a database server VM)
- `trigger_log_catchup` tool (on-demand log catchup for a time machine, ahead of the regular schedule)
- `scale_dbserver` tool (vertically scale a database server up/down via a Compute Profile)
- `update_alert` tool (resolve and/or acknowledge one or more alerts)
- `extend_database_storage` tool (add storage capacity to a database's data disk(s); undocumented in NDB's API spec, reverse-engineered from the GUI's "Extend Storage" action)

## [1.4.0] - 2026-07-21

### Changed
- Internal migration from the Server implementation to McpServer (Zod
  schemas, native MCP annotations). No interface change for exposed tools —
  bumped MINOR because of the significant structural code change.

## [1.3.0] - 2026-07-20

This release consolidates everything that shipped between the initial `1.0.0`
release and now. These changes were made without a formal versioning process;
this entry documents them retroactively so `1.3.0` becomes the first properly
tracked baseline. Going forward, releases follow [Semantic Versioning](https://semver.org/)
as described in [CONTRIBUTING.md](CONTRIBUTING.md#versioning).

### Added
- Token-based authentication, with a `configure` helper to generate tokens
- `get_profile` tool
- `update_dbserver` tool (mirrors `update_database`)
- NDB 2.8 support: tag management tools (`create_tag`, `update_tag`, `delete_tag`, `list_tags`), storage monitoring tools, `replicate_snapshot`
- Server-side advanced filtering on `list_*` tools, with documented comparator syntax
- Optional `limit`/`offset` pagination on `list_databases`, `list_dbservers`, `list_clones`, `list_time_machines`, `list_snapshots`, `list_clusters`
- MCP annotations (`readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint`) on all tools
- `requiresUserValidation` guard on deletion tools and `restore_database`

### Changed
- Upgraded `@modelcontextprotocol/sdk` from `0.4.0` to `1.29.0`
- Reduced token overhead in tool responses (trimmed tag verbosity, removed dead code)
- Normalized tool descriptions; renamed `get_database`'s load-metrics parameter
- Clarified `delete`/`remove` semantics on `delete_dbserver`/`remove_database`
- Deduplicated tags/properties mapping logic internally

### Fixed
- `list_dbservers` dropping all clones when `loadClones=true`
- Advanced filter comparators across `list_*` tools
- `list_tags` id/name filtering (moved client-side, was broken server-side)
- `create_dbserver` using the wrong `/profiles/{id}` endpoint (caused API 500s)
- Zod `.default().optional()` anti-pattern on 8 fields
- Removed an obsolete input-file call and a superfluous `list_slas` call from the provisioning flow

### Security
- Fixed `axios` vulnerabilities flagged by `npm audit`

## [1.0.0] - 2024-12-21

### Added
- Initial release of NDB MCP Server
- Complete MCP server implementation for Nutanix Database Service
- Support for all major NDB operations:
  - Database management (list, provision, register, update, deregister)
  - Clone operations (create, refresh, delete)
  - Time machine management (monitor, pause, resume)
  - Snapshot management (create, list, delete)
  - Infrastructure monitoring (clusters, servers, profiles, alerts)
- Authentication support (token-based and basic auth)
- Auto-retry mechanism for token expiration
- SSL certificate verification options
- Comprehensive error handling and logging
- Claude Desktop integration with auto-configuration
- Cross-platform support (macOS, Windows, Linux)
- Automated setup scripts for easy installation
- Complete documentation suite:
  - Installation guide
  - Configuration guide
  - Usage examples
  - Troubleshooting guide
  - Security recommendations
  - API reference
- Environment-specific configuration templates
- Connection testing utilities
- GitHub Actions workflows for CI/CD
- Issue templates and PR templates
- MIT License

### Security
- Secure credential management via environment variables
- SSL/TLS support with configurable verification
- Input validation and sanitization
- Protection against credential exposure in logs

### Documentation
- Comprehensive README with quick start guide
- Detailed installation and configuration documentation
- 30+ usage examples with natural language interactions
- Complete troubleshooting guide with diagnostic procedures
- Security best practices and recommendations
- API reference for all 30+ available tools

### Infrastructure
- TypeScript implementation with full type safety
- Modular architecture for maintainability
- Automated build and test pipeline
- Cross-platform installation scripts
- Development and production environment templates
- Contributing guidelines and code of conduct

## [0.1.0] - 2024-12-21

### Added
- Project initialization
- Basic project structure
- Initial documentation planning
- Repository setup and configuration

---

## Breaking Changes

None tracked before v1.3.0 (versioning was informal at that point). From v1.3.0 onward, breaking changes to exposed tools/parameters are called out per release — see [CONTRIBUTING.md](CONTRIBUTING.md#versioning).

---

For more details about any release, please see the [full commit history](https://github.com/rouxton/ndb-mcp-server/commits/main) or [release notes](https://github.com/rouxton/ndb-mcp-server/releases).
