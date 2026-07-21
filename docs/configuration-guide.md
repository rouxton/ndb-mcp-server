# Configuration Guide - Custom Instructions

## Overview

The NDB MCP Server configuration wizard helps you set up both basic connection settings and advanced custom instructions that modify how the AI assistant behaves when managing your NDB environment.

Basic connection settings (`NDB_BASE_URL`, credentials, SSL, timeouts) are covered in the [environment variables reference](setup-and-configuration.md#environment-variables-reference). This guide focuses on the behavior-shaping options layered on top: confirmation prompts, error handling, response style, and custom instructions.

## Configuration Wizard

```bash
npm run configure
```

## Behavior Control Variables

| Variable | Description | Values |
|----------|-------------|--------|
| `NDB_CONFIRM_CHANGES` | Ask for confirmation before creation/modification operations | `true` / `false` |
| `NDB_PAUSE_ON_ERROR` | Pause and offer options when an operation errors out | `true` / `false` |
| `NDB_RESPONSE_STYLE` | Response verbosity | `concise`, `verbose`, `structured` |
| `NDB_CUSTOM_INSTRUCTIONS` | Additional behavioral guidelines, pipe-separated | free text |

### Environment-Specific Presets

**Production** (high security and reliability):
```bash
NDB_CONFIRM_CHANGES=true
NDB_PAUSE_ON_ERROR=true
NDB_RESPONSE_STYLE=structured
NDB_CUSTOM_INSTRUCTIONS="Always recommend clustered deployment for production databases|Include security best practices in recommendations|Verify resource quotas before provisioning|Always mention backup and disaster recovery requirements"
```

**Development** (flexibility and speed):
```bash
NDB_CONFIRM_CHANGES=false
NDB_PAUSE_ON_ERROR=false
NDB_RESPONSE_STYLE=concise
NDB_CUSTOM_INSTRUCTIONS="Suggest cost-effective single instance deployments|Recommend PostgreSQL for new applications|Include debugging and monitoring tips|Prioritize development speed over high availability"
```

**Testing** (balance of safety and flexibility):
```bash
NDB_CONFIRM_CHANGES=true
NDB_PAUSE_ON_ERROR=true
NDB_RESPONSE_STYLE=verbose
NDB_CUSTOM_INSTRUCTIONS="Document all test scenarios|Include cleanup instructions|Suggest data anonymization for production clones|Recommend automated testing integration"
```

### Custom Instruction Syntax

Instructions are pipe (`|`) separated:
```bash
NDB_CUSTOM_INSTRUCTIONS="Instruction 1|Instruction 2|Instruction 3"
```

**Best practices:**
- Keep instructions specific and actionable
- Use positive language ("Recommend X" instead of "Don't use Y")
- Focus on domain-specific guidance
- Limit to 5-10 instructions for clarity

### Example Instructions by Domain

**Financial Services:**
```
Always include audit trail requirements for financial data
Recommend encryption for all data at rest and in transit
Include SOX and PCI DSS considerations in database design
```

**Healthcare:**
```
Always enable encryption at rest and in transit for PHI data
Include HIPAA compliance requirements in all recommendations
Recommend role-based access control implementation
```

**E-commerce:**
```
Prioritize high availability for customer-facing databases
Recommend read replicas for improved performance
Include disaster recovery planning for critical sales periods
```

**SaaS Multi-Tenant:**
```
Recommend tenant isolation strategies
Suggest per-tenant backup and recovery capabilities
Include data segregation requirements in design
```

**Microservices Architecture:**
```
Recommend service-specific databases to avoid coupling
Suggest containerized deployment patterns and event-driven architecture for data consistency
Include distributed transaction and service mesh considerations
```

**Multi-Cloud Environment:**
```
Always specify target cloud provider in recommendations
Include cross-cloud compatibility considerations
Recommend cloud-native backup solutions and region-specific compliance requirements
```

**Compliance-Heavy Environment:**
```
Always include audit trail requirements
Recommend encryption for all data at rest and in transit
Include access control, monitoring requirements, and compliance-specific backup retention policies
```

## Environment Variables Override

Override specific settings without editing `.env`:

```bash
NDB_CONFIRM_CHANGES=false npm start
NDB_RESPONSE_STYLE=verbose npm start
```

## Testing Your Configuration

```bash
npm run test:configuration   # Checks .env syntax, validates custom instructions
```
See [Testing & Validation](setup-and-configuration.md#testing--validation) for the full test suite (connection, MCP protocol, etc.).

## Troubleshooting

**Error: "Invalid NDB_RESPONSE_STYLE"**
- Must be one of: `concise`, `verbose`, `structured`

**Warning: "High number of custom instructions"**
- Consider consolidating similar instructions; focus on the most important guidelines

**Custom instructions not applying**
- Run `npm run build` to recompile TypeScript
- Run `npm run test:configuration` to check the parsed instructions
- Restart Claude Desktop / your MCP client after any change

**VSCode Agent not applying instructions**
- Restart VSCode after configuration changes
- Verify `settings.json` contains the correct environment variables
- Check the VSCode Output panel (View → Output → Model Context Protocol) for MCP server logs
