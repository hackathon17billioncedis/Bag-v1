# Remove Bag-v2 services. Never deletes %ProgramData%\Bag-v2 data/config/logs.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$nssm = Join-Path $here "tools\nssm.exe"
foreach ($svc in @("BagV2.Web","BagV2.Agent")) {
  & $nssm stop $svc 2>$null | Out-Null
  & $nssm remove $svc confirm 2>$null | Out-Null
  Write-Host "Removed $svc"
}
