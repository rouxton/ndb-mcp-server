# Claude Desktop Configuration Script for NDB MCP Server (Windows)
# Syncs every local .env/.env.<name> profile into Claude Desktop's MCP server
# config (one entry per profile), and offers to remove entries whose profile
# was deleted. See scripts/sync-claude-config.js for the actual logic.

$ErrorActionPreference = "Stop"

function Write-Info { param($Message) Write-Host "ℹ️  $Message" -ForegroundColor Blue }
function Write-Success { param($Message) Write-Host "✅ $Message" -ForegroundColor Green }
function Write-ErrorMsg { param($Message) Write-Host "❌ $Message" -ForegroundColor Red }

Write-Host ""
Write-Info "🔧 Syncing Claude Desktop configuration from local NDB environments..."
Write-Host ""

node scripts/sync-claude-config.js
if ($LASTEXITCODE -ne 0) {
    Write-ErrorMsg "Failed to update Claude Desktop configuration"
    Write-Info "Please configure manually using the documentation"
    exit 1
}

Write-Host ""
Write-Success "🎉 Claude Desktop configuration is up to date!"
Write-Host ""
Write-Info "Next steps:"
Write-Host "  1. 🔄 Restart Claude Desktop to load the new configuration"
Write-Host "  2. 💬 Start a new conversation with Claude"
Write-Host "  3. 🧪 Try: 'List all databases in NDB' (or 'Using ndb-<name>, ...' for a named environment)"
Write-Host ""
Write-Info "Troubleshooting:"
Write-Host "  • If tools don't appear: Check Claude Desktop settings"
Write-Host "  • Test MCP server: npm run test:mcp"
Write-Host "  • View logs: `$env:DEBUG='ndb:*'; npm start"
