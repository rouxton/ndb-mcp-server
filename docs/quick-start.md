# Quick Start Guide - NDB MCP Server

## 5-Minute Setup

### Step 1: Install and Configure
```bash
git clone https://github.com/rouxton/ndb-mcp-server.git
cd ndb-mcp-server
npm install
npm run configure  # Interactive wizard with custom instructions
```

### Step 2: Build and Test
```bash
npm run build
npm run test:all
```

### Step 3: Configure Your IDE
```bash
# For VSCode Agent Mode
npm run configure:vscode

# For Claude Desktop
npm run configure:claude
```

### Step 4: Start Using
Open your IDE and ask:
- *"List all PostgreSQL databases in production"*
- *"Create a development clone of the customer database"*
- *"What databases need backup attention?"*

## Configuration Presets

### Production Environment
```bash
npm run configure
# Select: production
# ✅ Clustered deployments recommended
# ✅ Security best practices included
# ✅ Confirmation required for changes
# ✅ Structured responses
```

### Development Environment
```bash
npm run configure
# Select: development  
# ✅ Cost-effective deployments
# ✅ PostgreSQL preference
# ✅ Debugging tips included
# ✅ Minimal confirmations
```

More presets and a full library of example instructions by industry (financial services, healthcare, e-commerce, SaaS, microservices, compliance...) are in the [Configuration Guide](configuration-guide.md#example-instructions-by-domain).

## Common Operations

### Create Production Database
```
You: "I need a production PostgreSQL database for our e-commerce platform"

Assistant with Production Config:
✅ I'll help you create a production PostgreSQL database. Based on your 
   production requirements, I recommend:

   📋 Configuration:
   • Clustered deployment (3+ nodes)
   • PostgreSQL 15+ for latest features
   • Encrypted storage and transit
   • Automated backup with 30-day retention
   • Performance monitoring enabled

   ⚠️  This operation will create new resources. Do you want to continue?
   [Requires confirmation due to NDB_CONFIRM_CHANGES=true]
```

### Clone for Development
```
You: "Clone the customer database for testing new features"

Assistant with Development Config:
✅ I'll create a development clone for feature testing.

   💡 Recommendations:
   • Single instance to reduce costs
   • Latest snapshot for current data
   • Data masking for sensitive fields
   • Debugging tools enabled

   🚀 Proceeding with clone creation...
   [No confirmation needed in development mode]
```

### Error Handling Examples
```
You: "Delete the production customer database"

Assistant with Error Protection:
❌ Error: Connection timeout to NDB server

   ⏸️ Operation paused. What would you like to do?
   1. Retry the operation
   2. Check network connectivity
   3. Verify NDB server status
   4. Cancel and investigate

   [Pause triggered by NDB_PAUSE_ON_ERROR=true]
```

## Testing Your Setup

### Validate Configuration
```bash
npm run test:configuration
# ✅ Checks .env file syntax
# ✅ Validates custom instructions
# ✅ Tests environment loading
```

### Test NDB Connection
```bash
npm run test:connection
# ✅ Verifies NDB API connectivity
# ✅ Tests authentication
# ✅ Validates permissions
```

Need multiple NDB environments (dev/staging/prod)? See [Multi-Environment Setup](setup-and-configuration.md#multi-environment-setup).

## Upgrading

```bash
# Backup current config
cp .env .env.backup

# Update code
git pull origin main
npm install
npm run build

# Validate the existing configuration still works
npm run test:configuration
```
See [CHANGELOG.md](../CHANGELOG.md) for what changed between versions, and re-run `npm run configure` if a release adds new configuration options.

## Troubleshooting

Connection, authentication, and setup issues: see [Troubleshooting Setup](setup-and-configuration.md#troubleshooting-setup).
Custom instructions or response style not behaving as expected: see [Configuration Guide troubleshooting](configuration-guide.md#troubleshooting).

## Get Help

See the [full documentation](../README.md#documentation) for detailed guides, or [open an issue](https://github.com/rouxton/ndb-mcp-server/issues) for bugs and feature requests.
