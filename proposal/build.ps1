$ErrorActionPreference = 'Stop'

$projectDir = Split-Path -Parent $MyInvocation.MyCommand.Path
$buildDir = Join-Path $projectDir 'build'
$outputPdf = Join-Path $projectDir 'AI-Titration-Proposal.pdf'
$xelatex = (Get-Command xelatex -ErrorAction Stop).Source

New-Item -ItemType Directory -Force $buildDir | Out-Null

Push-Location $projectDir
try {
    for ($i = 1; $i -le 2; $i++) {
        & $xelatex -interaction=nonstopmode -halt-on-error -output-directory=build main.tex
        if ($LASTEXITCODE -ne 0) {
            throw "XeLaTeX 第 $i 次编译失败，退出码：$LASTEXITCODE"
        }
    }
    Copy-Item (Join-Path $buildDir 'main.pdf') $outputPdf -Force
    Write-Output "已生成：$outputPdf"
}
finally {
    Pop-Location
}
