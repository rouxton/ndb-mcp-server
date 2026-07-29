# Claude Desktop Configuration Script for NDB MCP Server (Windows)
# Configures Claude Desktop to use the NDB MCP Server

# Set error handling
$ErrorActionPreference = "Stop"

# Function to write colored output
function Write-Info { 
    param($Message)
    Write-Host "ℹ️  $Message" -ForegroundColor Blue 
}

function Write-Success { 
    param($Message)
    Write-Host "✅ $Message" -ForegroundColor Green 
}

function Write-Warning { 
    param($Message)
    Write-Host "⚠️  $Message" -ForegroundColor Yellow 
}

function Write-Error { 
    param($Message)
    Write-Host "❌ $Message" -ForegroundColor Red 
}

# Function to check prerequisites
function Test-Prerequisites {
    param($EnvFile)

    # Check if the target env file exists
    if (-not (Test-Path $EnvFile)) {
        Write-Error "Configuration file $EnvFile not found"
        if ($EnvFile -eq ".env") {
            Write-Info "Please run '.\scripts\setup.ps1' or 'npm run configure' first"
        } else {
            Write-Info "Please run 'npm run configure' and enter the matching environment name first"
        }
        exit 1
    }

    # Check if dist/index.js exists
    if (-not (Test-Path "dist\index.js")) {
        Write-Error "Built server not found at dist\index.js"
        Write-Info "Please run 'npm run build' first"
        exit 1
    }

    Write-Success "Prerequisites met"
}

# Function to configure Claude Desktop
function Set-ClaudeDesktopConfig {
    param($EnvFile, $ServerKey)

    Write-Info "Configuring Claude Desktop integration (server entry: $ServerKey)..."

    $projectPath = Get-Location
    $configDir = "$env:APPDATA\Claude"
    $configFile = "$configDir\claude_desktop_config.json"
    
    # Create config directory if it doesn't exist
    if (-not (Test-Path $configDir)) {
        New-Item -ItemType Directory -Path $configDir -Force | Out-Null
        Write-Info "Created Claude Desktop configuration directory"
    }
    
    # Read existing config or create new one
    $config = @{}
    if (Test-Path $configFile) {
        Write-Info "Updating existing Claude Desktop configuration..."
        # Backup existing config
        $timestamp = Get-Date -Format 'yyyyMMdd_HHmmss'
        $backupFile = "$configFile.backup.$timestamp"
        Copy-Item $configFile $backupFile
        Write-Info "Backup created: $backupFile"
        
        try {
            $existingContent = Get-Content $configFile -Raw
            if ($existingContent.Trim()) {
                $config = $existingContent | ConvertFrom-Json -AsHashtable
            }
        }
        catch {
            Write-Warning "Could not parse existing configuration, creating new one"
            $config = @{}
        }
    }
    else {
        Write-Info "Creating new Claude Desktop configuration..."
    }
    
    if (-not $config.mcpServers) {
        $config.mcpServers = @{}
    }
    
    # Read environment variables from the target env file
    $envVars = @{}
    $envPath = Join-Path $projectPath $EnvFile

    if (Test-Path $envPath) {
        Get-Content $envPath | ForEach-Object {
            if ($_.Trim() -and -not $_.StartsWith('#')) {
                $parts = $_.Split('=', 2)
                if ($parts.Length -eq 2) {
                    $envVars[$parts[0].Trim()] = $parts[1].Trim()
                }
            }
        }
        Write-Info "Loaded environment variables from $EnvFile"
    }
    else {
        Write-Warning "No $EnvFile file found, configuration may be incomplete"
    }

    # Ensure all environment variables are written without extra quotes
    foreach ($key in $envVars.Keys) {
        $envVars[$key] = $envVars[$key] -replace '^"|"$', ''
    }

    # Only this named entry is added/replaced; other existing mcpServers entries
    # (including other NDB environments configured previously) are left untouched.
    $config.mcpServers[$ServerKey] = @{
        command = "node"
        args = @(Join-Path $projectPath "dist\index.js")
        env = $envVars
    }

    try {
        $config | ConvertTo-Json -Depth 10 | Set-Content $configFile -Encoding UTF8
        Write-Success "Claude Desktop configuration updated"
        Write-Info "Configuration file: $configFile"
        Write-Info "Server entry: $ServerKey"
    }
    catch {
        Write-Error "Failed to update Claude Desktop configuration: $($_.Exception.Message)"
        Write-Info "Please configure manually using the documentation"
        exit 1
    }
}

# Function to display final instructions
function Show-FinalInstructions {
    param($ServerKey)

    Write-Host ""
    Write-Success "🎉 Claude Desktop configuration completed!"
    Write-Host ""
    Write-Info "Next steps:"
    Write-Host "  1. 🔄 Restart Claude Desktop to load the new configuration"
    Write-Host "  2. 💬 Start a new conversation with Claude"
    if ($ServerKey -eq "ndb") {
        Write-Host "  3. 🧪 Try: 'List all databases in NDB'"
    } else {
        Write-Host "  3. 🧪 Try: 'Using $ServerKey, list all databases'"
    }
    Write-Host "  4. 📖 Check the documentation for more examples"
    Write-Host ""
    Write-Warning "Important: You must restart Claude Desktop for changes to take effect"
    Write-Host ""
    Write-Info "Troubleshooting:"
    Write-Host "  • If tools don't appear: Check Claude Desktop settings"
    Write-Host "  • Test MCP server: npm run test:mcp"
    Write-Host "  • View logs: `$env:DEBUG='ndb:*'; npm start"
    Write-Host ""
}

# Main function
function Start-ClaudeConfiguration {
    param([string]$EnvName = "")

    $envFile = ".env"
    $serverKey = "ndb"
    if ($EnvName) {
        $envFile = ".env.$EnvName"
        $serverKey = "ndb-$EnvName"
    }

    Write-Host ""
    Write-Info "🔧 Configuring Claude Desktop for NDB MCP Server..."
    Write-Host ""

    try {
        # Check prerequisites
        Test-Prerequisites -EnvFile $envFile
        Write-Host ""

        # Configure Claude Desktop
        Set-ClaudeDesktopConfig -EnvFile $envFile -ServerKey $serverKey
        Write-Host ""

        # Show final instructions
        Show-FinalInstructions -ServerKey $serverKey
    }
    catch {
        Write-Error "Configuration failed: $($_.Exception.Message)"
        exit 1
    }
}

# Run main function
Start-ClaudeConfiguration -EnvName $args[0]
