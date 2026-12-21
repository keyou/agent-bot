param(
    [ValidateSet('Install', 'Start', 'Status')][string]$Action = 'Install',
    [ValidatePattern('^[A-Za-z0-9_-]+$')][string]$Distribution = 'AgentBot-Docker'
)
$ErrorActionPreference = 'Stop'
$dataRoot = Join-Path $env:USERPROFILE '.agent-bot'
$integrationRoot = Join-Path $dataRoot 'docker-integration'
$binRoot = Join-Path $env:USERPROFILE '.local\bin'

function Invoke-WslChecked([string[]]$Arguments) {
    & wsl.exe @Arguments
    if ($LASTEXITCODE -ne 0) { throw "WSL command failed with exit code $LASTEXITCODE" }
}

function Start-DockerKeeper {
    $existing = Get-CimInstance Win32_Process -Filter "Name = 'wsl.exe'" |
        Where-Object { $_.CommandLine -match ('-d\s+' + [regex]::Escape($Distribution) + '\s') -and $_.CommandLine -match 'sleep infinity' }
    if (-not $existing) {
        Start-Process -FilePath 'wsl.exe' -ArgumentList @('-d', $Distribution, '-u', 'root', '--exec', 'sleep', 'infinity') -WindowStyle Hidden | Out-Null
    }
    Invoke-WslChecked @('-d', $Distribution, '-u', 'root', '--exec', 'systemctl', 'start', 'docker')
}

if ($Action -eq 'Install') {
    if (-not (Get-Command wsl.exe -ErrorAction SilentlyContinue)) { throw 'Install WSL 2 with virtualization support before running this installer.' }
    $distributions = ((& wsl.exe --list --quiet) -replace [char]0, '')
    if ($LASTEXITCODE -ne 0) { throw 'Cannot query WSL distributions.' }
    if ($distributions.Trim() -notcontains $Distribution) {
        Invoke-WslChecked @('--install', '--web-download', '--distribution', 'Ubuntu-24.04', '--name', $Distribution, '--location', (Join-Path $dataRoot 'docker-engine'), '--no-launch')
    }
    $installer = Join-Path $PSScriptRoot 'install-docker-engine.sh'
    $linuxInstaller = (& wsl.exe -d $Distribution -u root --exec wslpath -a -u $installer.Replace('\', '/')).Trim()
    if ($LASTEXITCODE -ne 0) { throw 'Cannot resolve the Docker installer path.' }
    Invoke-WslChecked @('-d', $Distribution, '-u', 'root', '--exec', 'bash', $linuxInstaller)
    New-Item -ItemType Directory -Force -Path $integrationRoot, $binRoot | Out-Null
    Copy-Item -LiteralPath $PSCommandPath -Destination (Join-Path $integrationRoot 'windows-docker.ps1') -Force
    $shim = @'
& wsl.exe -d __DISTRO__ -u root --exec docker @args
exit $LASTEXITCODE
'@
    Set-Content -LiteralPath (Join-Path $binRoot 'docker.ps1') -Value $shim.Replace('__DISTRO__', $Distribution) -Encoding UTF8
    Set-Content -LiteralPath (Join-Path $binRoot 'docker.cmd') -Value '@powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0docker.ps1" %*' -Encoding ASCII
    $userPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if (($userPath -split ';') -notcontains $binRoot) {
        [Environment]::SetEnvironmentVariable('Path', ($userPath.TrimEnd(';') + ';' + $binRoot), 'User')
    }
    $startup = Join-Path ([Environment]::GetFolderPath('Startup')) 'AgentBot Docker.vbs'
    $startupScript = @'
Set shell = CreateObject("WScript.Shell")
shell.Run "powershell.exe -NoProfile -ExecutionPolicy Bypass -File ""__SCRIPT__"" -Action Start -Distribution __DISTRO__", 0, False
'@
    Set-Content -LiteralPath $startup -Value $startupScript.Replace('__SCRIPT__', (Join-Path $integrationRoot 'windows-docker.ps1')).Replace('__DISTRO__', $Distribution) -Encoding Unicode
    Start-DockerKeeper
} elseif ($Action -eq 'Start') {
    Start-DockerKeeper
    $deploymentRoot = Join-Path $dataRoot 'cloud-docker'
    $deploymentState = Join-Path $deploymentRoot 'deployment.json'
    if (Test-Path -LiteralPath $deploymentState) {
        $deployment = Get-Content -LiteralPath $deploymentState -Raw | ConvertFrom-Json
        if ($deployment.wsl -eq $Distribution -and $deployment.provisioner -and (Test-Path -LiteralPath $deployment.provisioner)) {
            # WSL can receive a new address after Windows restarts. Regenerate
            # TURN candidates and recreate the stack while preserving volumes.
            $arguments = '"{0}" up --directory "{1}"' -f $deployment.provisioner, $deploymentRoot
            $startOptions = @{
                FilePath = $deployment.node; ArgumentList = $arguments; WindowStyle = 'Hidden'
                WorkingDirectory = $deploymentRoot; Wait = $true; PassThru = $true
                RedirectStandardOutput = Join-Path $deploymentRoot 'startup.log'
                RedirectStandardError = Join-Path $deploymentRoot 'startup-progress.log'
            }
            $provisioning = Start-Process @startOptions
            if ($provisioning.ExitCode -ne 0) { throw 'Cloud startup failed; inspect cloud-docker/startup-progress.log.' }
        }
    }
}
Invoke-WslChecked @('-d', $Distribution, '-u', 'root', '--exec', 'docker', 'version', '--format', '{{.Server.Version}}')
Invoke-WslChecked @('-d', $Distribution, '-u', 'root', '--exec', 'docker', 'compose', 'version')
