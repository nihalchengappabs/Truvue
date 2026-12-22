$ErrorActionPreference = 'Stop'
$configDir = Join-Path $env:LOCALAPPDATA 'TruVue'
$configFile = Join-Path $configDir 'cloud-workspace.xml'
$python = Join-Path $PSScriptRoot '..\.venv-cloud\Scripts\python.exe'
if (-not (Test-Path -LiteralPath $python)) {
    throw 'Create .venv-cloud and install backend/requirements-cloud.txt first.'
}
if (-not (Test-Path -LiteralPath $configFile)) {
    $storageKey = Read-Host 'Paste your Supabase server secret key' -AsSecureString
    $workspaceKey = Read-Host 'Choose a private TruVue workspace key to enter in the Cases page' -AsSecureString
    if (-not $storageKey.Length -or -not $workspaceKey.Length) { throw 'Both keys are required.' }
    New-Item -ItemType Directory -Path $configDir -Force | Out-Null
    @{ Storage = $storageKey; Workspace = $workspaceKey } | Export-Clixml -LiteralPath $configFile
}
$config = Import-Clixml -LiteralPath $configFile
$env:TRUVUE_SUPABASE_URL = 'https://fsjuplwbemecrvdxhusy.supabase.co'
$env:TRUVUE_SUPABASE_STORAGE_KEY = [System.Net.NetworkCredential]::new('', $config.Storage).Password
$env:TRUVUE_API_KEY = [System.Net.NetworkCredential]::new('', $config.Workspace).Password
$env:TRUVUE_SUPABASE_BUCKET = 'truvue-cases'
Push-Location (Join-Path $PSScriptRoot '..')
try {
    & $python -m uvicorn backend.cloud_app:app --host 127.0.0.1 --port 8000
} finally {
    Pop-Location
}
