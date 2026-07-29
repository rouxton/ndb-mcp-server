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

## Custom Instructions by Environment

The wizard asks whether you want to add custom instructions (pipe-separated, free text) — there's no built-in "production"/"development" preset selection, but you can tailor the instructions you enter to the environment:

**Production-oriented example:**
```
Always recommend clustered deployment for production databases
Include security best practices in recommendations
Verify resource quotas before provisioning
```

**Development-oriented example:**
```
Suggest cost-effective single instance deployments
Recommend PostgreSQL for new applications
Include debugging and monitoring tips
```

A full library of example instructions by industry (financial services, healthcare, e-commerce, SaaS, microservices, compliance...) is in the [Configuration Guide](configuration-guide.md#example-instructions-by-domain).

## Common Operations

### Create Production Database
```
You: "I need a production PostgreSQL database for our e-commerce platform"

Assistant (with production-oriented custom instructions):
✅ I'll help you create a production PostgreSQL database. Based on your 
   production requirements, I recommend:

   📋 Configuration:
   • Clustered deployment (3+ nodes)
   • PostgreSQL 15+ for latest features
   • Encrypted storage and transit
   • Automated backup with 30-day retention
   • Performance monitoring enabled

   ⚠️  This operation will create new resources. Do you want to continue?
   [Asking for confirmation before changes is one of the server's built-in
   instructions — see src/index.ts — not something toggled by a custom
   instruction or env var]
```

### Clone for Development
```
You: "Clone the customer database for testing new features"

Assistant (with development-oriented custom instructions):
✅ I'll create a development clone for feature testing.

   💡 Recommendations:
   • Single instance to reduce costs
   • Latest snapshot for current data
   • Data masking for sensitive fields
   • Debugging tools enabled

   ⚠️  This operation will create new resources. Do you want to continue?
```

### Error Handling Examples
```
You: "Delete the production customer database"

Assistant:
❌ Error: Connection timeout to NDB server

   ⏸️ I won't retry this automatically — what would you like to do?
   1. Retry the operation
   2. Check network connectivity
   3. Verify NDB server status
   4. Cancel and investigate

   [Stopping on error and asking the user, rather than retrying alone,
   is also one of the server's always-on built-in instructions]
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

Need multiple NDB environments (dev/staging/prod)? See [Multi-Environment Setup](setup-and-configuration.md#multi-environment-setup). Already configured a few and lost track? `npm run configure:list` shows them all.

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
