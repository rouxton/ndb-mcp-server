#!/bin/bash

# Claude Desktop Configuration Script for NDB MCP Server
# Syncs every local .env/.env.<name> profile into Claude Desktop's MCP server
# config (one entry per profile), and offers to remove entries whose profile
# was deleted. See scripts/sync-claude-config.js for the actual logic.

set -e

RED='\033[0;31m'
GREEN='\033[0;32m'
BLUE='\033[0;34m'
NC='\033[0m'

print_info() { echo -e "${BLUE}ℹ️  $1${NC}"; }
print_success() { echo -e "${GREEN}✅ $1${NC}"; }
print_error() { echo -e "${RED}❌ $1${NC}"; }

echo
print_info "🔧 Syncing Claude Desktop configuration from local NDB environments..."
echo

if node scripts/sync-claude-config.js; then
    echo
    print_success "🎉 Claude Desktop configuration is up to date!"
    echo
    print_info "Next steps:"
    echo "  1. 🔄 Restart Claude Desktop to load the new configuration"
    echo "  2. 💬 Start a new conversation with Claude"
    echo "  3. 🧪 Try: 'List all databases in NDB' (or \"Using ndb-<name>, ...\" for a named environment)"
    echo
    print_info "Troubleshooting:"
    echo "  • If tools don't appear: Check Claude Desktop settings"
    echo "  • Test MCP server: npm run test:mcp"
    echo "  • View logs: DEBUG=ndb:* npm start"
else
    print_error "Failed to update Claude Desktop configuration"
    print_info "Please configure manually using the documentation"
    exit 1
fi
