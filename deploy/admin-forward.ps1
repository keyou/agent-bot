param([Parameter(Mandatory=$true)][string]$Node, [Parameter(Mandatory=$true)][string]$StateFile)
$ErrorActionPreference = 'Stop'
$scriptFile = Join-Path $PSScriptRoot 'admin-forward.mjs'
$existing = Get-CimInstance Win32_Process -Filter "Name = 'node.exe'" |
    Where-Object { $_.CommandLine -and $_.CommandLine.Contains($scriptFile) -and $_.CommandLine.Contains($StateFile) }
if (-not $existing) {
    $arguments = '"{0}" "{1}"' -f $scriptFile, $StateFile
    $directory = Split-Path -Parent $StateFile
    Start-Process -FilePath $Node -ArgumentList $arguments -WindowStyle Hidden `
        -RedirectStandardOutput (Join-Path $directory 'admin-forward.log') `
        -RedirectStandardError (Join-Path $directory 'admin-forward-errors.log') | Out-Null
}
