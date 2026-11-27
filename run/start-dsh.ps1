param(
    [string]$DshCli
)

$ErrorActionPreference = 'Stop'
if ($DshCli) {
    $cli = (Resolve-Path -LiteralPath $DshCli).Path
    $launch = 'node.exe'
    $cliArgs = @($cli)
} else {
    $installed = Get-Command dsh.cmd -CommandType Application -ErrorAction SilentlyContinue | Select-Object -First 1
    $launch = if ($installed) { $installed.Source } else { Join-Path $env:LOCALAPPDATA 'deepseek-harness\bin\dsh.cmd' }
    if (-not (Test-Path -LiteralPath $launch -PathType Leaf)) { throw '未找到 DSH，请用 -DshCli 指定 bin.js。' }
    $cliArgs = @()
}
$env:AGENT_TITRATION_RUNTIME_DIRECTORY = $PSScriptRoot
$env:DSH_HOME = Join-Path $PSScriptRoot 'dsh'
$profile = Join-Path $env:DSH_HOME 'profiles\web\package.json'
if (-not (Test-Path -LiteralPath $profile -PathType Leaf)) {
    throw "DSH Web profile is missing at $env:DSH_HOME."
}

Push-Location (Split-Path -Parent $PSScriptRoot)
try {
    & $launch @cliArgs web --host 127.0.0.1 --port 51142 --no-open
    exit $LASTEXITCODE
} finally {
    Pop-Location
}
