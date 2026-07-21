# Claude Desktop Integration Guide

Claude Desktop-specific configuration for the NDB MCP Server. For everything that isn't Claude Desktop-specific — environment variables, authentication, multi-environment `.env` files, general troubleshooting — see the [Setup & Configuration Guide](setup-and-configuration.md), which is the canonical reference.

## Table of Contents

- [Prerequisites](#prerequisites)
- [Automated Configuration](#automated-configuration)
- [Manual Configuration](#manual-configuration)
- [Multiple Environments in Claude Desktop](#multiple-environments-in-claude-desktop)
- [Testing Integration](#testing-integration)
- [Troubleshooting](#troubleshooting)

## Prerequisites

- ✅ **NDB MCP Server installed**: `./scripts/setup.sh` (or `setup.ps1` on Windows)
- ✅ **Environment configured**: `.env` file exists with valid NDB credentials
- ✅ **Project built**: `dist/index.js` exists (`npm run build`)
- ✅ **Connection tested**: `npm run test:connection` passes
- ✅ **Claude Desktop installed**: [Download from Anthropic](https://claude.ai/download)

## Automated Configuration

```bash
./scripts/configure-claude.sh                      # Unix/Linux/macOS
.\scripts\configure-claude.ps1                      # Windows PowerShell
# or
npm run configure:claude                            # Unix/Linux/macOS only
```

This script checks prerequisites, detects your Claude Desktop configuration file, backs it up, and merges in (or updates) the `ndb` server entry with absolute paths and your `.env` values — without touching any other MCP servers you already have configured.

**Configuration file locations:**
- **macOS**: `~/Library/Application Support/Claude/claude_desktop_config.json`
- **Windows**: `%APPDATA%/Claude/claude_desktop_config.json`
- **Linux**: `~/.config/Claude/claude_desktop_config.json`

## Manual Configuration

If you prefer manual control, edit the configuration file directly. See [Setup & Configuration](setup-and-configuration.md#environment-variables-reference) for the full list of environment variables.

**Basic (username/password):**
```json
{
  "mcpServers": {
    "ndb": {
      "command": "node",
      "args": ["/absolute/path/to/ndb-mcp-server/dist/index.js"],
      "env": {
        "NDB_BASE_URL": "https://your-ndb-server.company.com",
        "NDB_USERNAME": "your-username",
        "NDB_PASSWORD": "your-password"
      }
    }
  }
}
```

**Token-based (recommended):**
```json
{
  "mcpServers": {
    "ndb": {
      "command": "node",
      "args": ["/absolute/path/to/ndb-mcp-server/dist/index.js"],
      "env": {
        "NDB_BASE_URL": "https://your-ndb-server.company.com",
        "NDB_TOKEN": "your-api-token",
        "NDB_VERIFY_SSL": "true"
      }
    }
  }
}
```

Any variable from `.env` (e.g. `DEBUG=ndb:*`) can be added the same way under `env`.

**Notes:**
- Use **absolute paths** to `dist/index.js`
- **Restart Claude Desktop** after any change to this file
- Validate independently first with `npm run test:mcp`

## Multiple Environments in Claude Desktop

Give each NDB environment its own entry, with a distinct name and its own `env` block:

```json
{
  "mcpServers": {
    "ndb-dev": {
      "command": "node",
      "args": ["/absolute/path/to/ndb-mcp-server/dist/index.js"],
      "env": {
        "NDB_BASE_URL": "https://ndb-dev.company.local",
        "NDB_USERNAME": "dev-automation",
        "NDB_PASSWORD": "dev-password",
        "NDB_VERIFY_SSL": "false"
      }
    },
    "ndb-prod": {
      "command": "node",
      "args": ["/absolute/path/to/ndb-mcp-server/dist/index.js"],
      "env": {
        "NDB_BASE_URL": "https://ndb-prod.company.com",
        "NDB_TOKEN": "your-production-api-token",
        "NDB_VERIFY_SSL": "true"
      }
    }
  }
}
```

Use descriptive, consistent names (`ndb-company-prod` rather than just `ndb-prod`) if you manage several organizations or customers. Once configured, refer to the environment by name in conversation: *"Using ndb-dev, show me all test databases."*

If you already maintain per-environment `.env.dev` / `.env.staging` / `.env.prod` files (see [Setup & Configuration](setup-and-configuration.md#multi-environment-setup)), point each entry at a wrapper command instead of duplicating variables in JSON:

```json
{
  "mcpServers": {
    "ndb-dev": {
      "command": "bash",
      "args": ["-c", "cd /absolute/path/to/ndb-mcp-server && cp .env.dev .env && node dist/index.js"]
    }
  }
}
```

## Testing Integration

1. **Restart Claude Desktop** completely
2. **Start a new conversation** and try: *"List all databases in NDB"*
3. If needed, validate the server independently first: `npm run test:mcp`

## Troubleshooting

For connection, authentication, and SSL errors, see [Troubleshooting Setup](setup-and-configuration.md#troubleshooting-setup). Claude Desktop-specific issues:

**Tools not appearing in Claude / "I don't have access to those tools":**
1. Completely close and reopen Claude Desktop
2. Verify `claude_desktop_config.json` is valid JSON (`jq . <path>` or `python -m json.tool <path>`)
3. Verify the `args` path to `dist/index.js` is absolute and correct
4. Run `npm run test:mcp` to confirm the server works independently

**Corrupted configuration file:**
```bash
# Restore from the backup created by configure-claude
ls -la ~/.config/Claude/claude_desktop_config.json.backup.*
cp ~/.config/Claude/claude_desktop_config.json.backup.YYYYMMDD_HHMMSS ~/.config/Claude/claude_desktop_config.json
```

For more usage examples once integration works, see [Usage Examples](usage-examples.md).
