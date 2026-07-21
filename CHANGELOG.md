# Changelog

All notable changes to this project will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.0.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [Unreleased]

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

## Version History Summary

- **v1.3.0**: First formally tracked release — consolidates NDB 2.8 support, tagging, pagination, and semantics fixes accumulated since v1.0.0
- **v1.0.0**: Initial public release with complete functionality
- **v0.1.0**: Project initialization

## Upgrade Guide

### From v0.1.0 to v1.0.0
This is the first functional release. Follow the installation guide in the README.md for initial setup.

## Breaking Changes

None tracked before v1.3.0 (versioning was informal at that point). From v1.3.0 onward, breaking changes to exposed tools/parameters are called out per release — see [CONTRIBUTING.md](CONTRIBUTING.md#versioning).

## Migration Notes

This is the initial release, so no migration is needed.

## Known Issues

Please check the [GitHub Issues](https://github.com/rouxton/ndb-mcp-server/issues) for current known issues and their status.

## Contributors

Thank you to all contributors who helped make this release possible!

- Initial development and documentation
- Testing and validation
- Community feedback and suggestions

---

For more details about any release, please see the [full commit history](https://github.com/rouxton/ndb-mcp-server/commits/main) or [release notes](https://github.com/rouxton/ndb-mcp-server/releases).
