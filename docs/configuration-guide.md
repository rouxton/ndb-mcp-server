# Configuration Guide - Custom Instructions

## Overview

The NDB MCP Server configuration wizard helps you set up both basic connection settings and advanced custom instructions that modify how the AI assistant behaves when managing your NDB environment.

## Configuration Wizard

Run the interactive configuration wizard:

```bash
npm run configure
```

## Configuration Sections

### 1. Basic Connection Settings

- **NDB Base URL**: Your Nutanix Database Service endpoint
- **SSL Verification**: Whether to verify SSL certificates
- **Authentication**: Basic (username/password) or Token-based
- **Credentials**: Username/password or generated token

### 2. Custom Instructions

Custom instructions are additional guidelines that shape how the AI assistant behaves beyond the standard confirmation and error handling settings.

#### Custom Instructions Examples


## Environment-Specific Configurations

### Production Environment
```bash
# High security and reliability
NDB_CONFIRM_CHANGES=true
NDB_PAUSE_ON_ERROR=true
NDB_RESPONSE_STYLE=structured
NDB_CUSTOM_INSTRUCTIONS="Always recommend clustered deployment for production databases|Include security best practices in recommendations|Verify resource quotas before provisioning|Always mention backup and disaster recovery requirements"
```

### Development Environment
```bash
# Flexibility and speed
NDB_CONFIRM_CHANGES=false
NDB_PAUSE_ON_ERROR=false
NDB_RESPONSE_STYLE=concise
NDB_CUSTOM_INSTRUCTIONS="Suggest cost-effective single instance deployments|Recommend PostgreSQL for new applications|Include debugging and monitoring tips|Prioritize development speed over high availability"
```

### Testing Environment
```bash
# Balance of safety and flexibility
NDB_CONFIRM_CHANGES=true
NDB_PAUSE_ON_ERROR=true
NDB_RESPONSE_STYLE=verbose
NDB_CUSTOM_INSTRUCTIONS="Document all test scenarios|Include cleanup instructions|Suggest data anonymization for production clones|Recommend automated testing integration"
```

## Testing Your Configuration

### Validate Configuration
```bash
npm run test:configuration
```

### Test Custom Instructions
```bash
npm run test:custom-instructions
```

### Test NDB Connection
```bash
npm run test:connection
```

### Full Test Suite
```bash
npm run test:all
```

## Advanced Configuration

### Multiple Environments

Create environment-specific configurations:

```bash
# Create production config
npm run configure  # Choose environment name: "production"
# Creates .env.production

# Create development config
npm run configure  # Choose environment name: "development"
# Creates .env.development
```

### Environment Variables Override

You can override specific settings via environment variables:

```bash
# Override confirmation setting
NDB_CONFIRM_CHANGES=false npm start

# Override response style
NDB_RESPONSE_STYLE=verbose npm start
```

### Custom Instruction Syntax

Custom instructions use pipe (`|`) separation:

```bash
NDB_CUSTOM_INSTRUCTIONS="Instruction 1|Instruction 2|Instruction 3"
```

**Best Practices:**
- Keep instructions specific and actionable
- Use positive language ("Recommend X" instead of "Don't use Y")
- Focus on domain-specific guidance
- Limit to 5-10 instructions for clarity

## Troubleshooting

### Configuration Issues

**Error: "Missing required field: NDB_BASE_URL"**
- Run `npm run configure` and provide valid NDB URL

**Error: "Invalid NDB_RESPONSE_STYLE"**
- Must be one of: concise, verbose, structured

**Warning: "High number of custom instructions"**
- Consider consolidating similar instructions
- Focus on most important guidelines

### Testing Issues

**Error: "Could not parse .env file"**
- Check for syntax errors in .env file
- Ensure proper quoting of values with special characters

**Error: "Custom instructions not loading"**
- Run `npm run build` to compile TypeScript
- Check that .env file contains valid configuration

### Integration Issues

**VSCode Agent not applying instructions**
- Restart VSCode after configuration changes
- Verify settings.json contains correct environment variables
- Check VSCode output panel for MCP server logs

## Examples

### Complete Production Setup

1. **Run configuration wizard:**
   ```bash
   npm run configure
   ```

2. **Choose settings:**
   - Environment: `production`
   - Preset: `production`
   - Confirm changes: `yes`
   - Pause on errors: `yes`
   - Response style: `structured`

3. **Test configuration:**
   ```bash
   npm run test:all
   ```

4. **Deploy to Claude Desktop:**
   ```bash
   npm run configure:claude
   ```

### Custom Instructions for Specific Use Cases

**Multi-Cloud Environment:**
```
Always specify target cloud provider in recommendations
Include cross-cloud compatibility considerations
Recommend cloud-native backup solutions
Suggest region-specific compliance requirements
```

**Microservices Architecture:**
```
Recommend service-specific databases
Suggest containerized deployment patterns
Include service mesh considerations for database connectivity
Recommend per-service backup strategies
```

**Compliance-Heavy Environment:**
```
Always include audit trail requirements
Recommend encryption for all data at rest and in transit
Suggest compliance-specific backup retention policies
Include access control and monitoring requirements
```
