# Remove Bag-v1 services. Never deletes %ProgramData%\Bag-v1 data/config/logs.
$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$nssm = Join-Path $here "tools\nssm.exe"
foreach ($svc in @("BagV1.Web","BagV1.Agent")) {
  & $nssm stop $svc 2>$null | Out-Null
  & $nssm remove $svc confirm 2>$null | Out-Null
  Write-Host "Removed $svc"
}
