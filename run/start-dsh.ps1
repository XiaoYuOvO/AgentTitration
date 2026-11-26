param(
    [string]$DshCli = 'G:\Deepseek Harness Desktop v0.2.0-rc-2\dependencies\dsh\node_modules\@deepseek-ai\dsh\lib\bin.js'
)

$ErrorActionPreference = 'Stop'
$cli = (Resolve-Path -LiteralPath $DshCli).Path
$env:AGENT_TITRATION_RUNTIME_DIRECTORY = $PSScriptRoot
$env:DSH_HOME = Join-Path $PSScriptRoot 'dsh'
$profile = Join-Path $env:DSH_HOME 'profiles\web\package.json'
if (-not (Test-Path -LiteralPath $profile -PathType Leaf)) {
    throw "DSH Web profile is missing at $env:DSH_HOME."
}

Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    & node.exe $cli web --host 127.0.0.1 --port 51142 --no-open
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
