# Install Bag-v2 services (Web :3000 via node, Agent :8001 via python) with NSSM.
# Run elevated. Adjust $AppDir to where the Bag-v2 (Next.js build) lives.
param(
  [string]$AppDir = "$env:ProgramData\Bag-v2\app",
  [string]$AgentDir = "$env:ProgramData\Bag-v2\agent",
  [string]$NodeExe = "node",
  [string]$PythonExe = "python"
)
$ErrorActionPreference = "Stop"
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$nssm = Join-Path $here "tools\nssm.exe"
if (-not (Test-Path $nssm)) { throw "nssm.exe missing in $here\tools" }
$logDir = "$env:ProgramData\Bag-v2\logs"
New-Item -ItemType Directory -Force -Path $logDir | Out-Null

function Install-Svc($name, $display, $exe, $args, $dir, $extraEnv) {
  & $nssm stop $name 2>$null | Out-Null
  & $nssm remove $name confirm 2>$null | Out-Null
  & $nssm install $name $exe $args
  & $nssm set $name DisplayName $display
  & $nssm set $name Description $display
  & $nssm set $name AppDirectory $dir
  & $nssm set $name AppStdout "$logDir\$name.log"
  & $nssm set $name AppStderr "$logDir\$name.err.log"
  & $nssm set $name AppRotateFiles 1
  & $nssm set $name AppRotateBytes 10485760
  & $nssm set $name Start SERVICE_AUTO_START
  & $nssm set $name AppExit Default Restart
  & $nssm set $name AppRestartDelay 10000
  foreach ($e in $extraEnv) { & $nssm set $name AppEnvironmentExtra $e }
}

Install-Svc "BagV2.Web" "Bag-v2 Web (127.0.0.1:3002)" $NodeExe "node_modules\next\dist\bin\next start -p 3002" $AppDir @("NODE_ENV=production")
Install-Svc "BagV2.Agent" "Bag-v2 Agent (127.0.0.1:8100)" $PythonExe "agent_service.py" $AgentDir @()

Start-Service BagV2.Web; Start-Service BagV2.Agent
Write-Host "Installed. Web: http://127.0.0.1:3002  Agent health: http://127.0.0.1:8100/health"
