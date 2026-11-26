$ErrorActionPreference = 'Stop'

$repo = Split-Path -Parent $PSScriptRoot
$cli = Join-Path $repo 'dist\shared-service\src\cli.js'
$config = Join-Path $PSScriptRoot 'config\service.json'
if (-not (Test-Path -LiteralPath $cli -PathType Leaf)) {
    throw "Shared service build is missing. Run npm run build in $repo."
}
if (-not (Test-Path -LiteralPath $config -PathType Leaf)) {
    throw "Field runtime has not been initialized at $PSScriptRoot."
}

& node.exe --enable-source-maps $cli service run --pico-field --runtime $PSScriptRoot
exit $LASTEXITCODE
