# Compares this browser (packaged build) with Microsoft Edge under identical conditions:
#   - time from process start until the main window exists (5 warm starts each)
#   - private memory of all processes with 1, 5, 10 and 20 open tabs (same URLs)
# Both browsers run with a fresh, temporary profile and without extensions.
#
#   powershell -ExecutionPolicy Bypass -File scripts\bench-compare.ps1 -Exe <path to OpenNull.exe> -Out docs\reports\bench-compare.json
param(
  [Parameter(Mandatory = $true)][string]$Exe,
  [string]$Out = 'bench-compare.json',
  [string]$Edge = "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
  [ValidateSet('both', 'opennull', 'edge')][string]$Browsers = 'both',
  [int]$StartupRuns = 5,
  [int]$SettleSeconds = 30
)
$ErrorActionPreference = 'Stop'

$Urls = @(
  'https://de.wikipedia.org/wiki/Webbrowser', 'https://de.wikipedia.org/wiki/Internet', 'https://de.wikipedia.org/wiki/World_Wide_Web',
  'https://de.wikipedia.org/wiki/Hypertext_Transfer_Protocol', 'https://de.wikipedia.org/wiki/JavaScript', 'https://de.wikipedia.org/wiki/Chromium_(Browser)',
  'https://de.wikipedia.org/wiki/Schweiz', 'https://de.wikipedia.org/wiki/Europa', 'https://de.wikipedia.org/wiki/Mathematik', 'https://de.wikipedia.org/wiki/Physik',
  'https://de.wikipedia.org/wiki/Informatik', 'https://de.wikipedia.org/wiki/Datenschutz', 'https://de.wikipedia.org/wiki/Kryptographie', 'https://de.wikipedia.org/wiki/Betriebssystem',
  'https://de.wikipedia.org/wiki/Linux', 'https://de.wikipedia.org/wiki/Microsoft_Windows', 'https://de.wikipedia.org/wiki/MacOS', 'https://de.wikipedia.org/wiki/Open_Source',
  'https://de.wikipedia.org/wiki/Freie_Software', 'https://de.wikipedia.org/wiki/Werbeblocker'
)

function Stop-Profile([string]$ProfileDir) {
  $needle = [regex]::Escape($ProfileDir)
  Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $needle } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Milliseconds 800
}

function Start-Browser([string]$Path, [string]$ProfileDir, [string[]]$PageUrls) {
  # Electron refuses to start when anything follows a URL argument (protection against argument
  # injection through protocol links). URLs therefore go after the "--" separator, which Chromium accepts too.
  # --no-session-restore: this browser reopens the previous tabs by default (Edge does not), which would add tabs to every run.
  $arguments = @("--user-data-dir=`"$ProfileDir`"", '--no-first-run', '--no-default-browser-check', '--no-session-restore')
  if ($PageUrls.Count -gt 0) { $arguments += @('--') + $PageUrls }
  return Start-Process -FilePath $Path -ArgumentList $arguments -PassThru
}

function Measure-Startup([string]$Path, [string]$ProfileDir) {
  $watch = [System.Diagnostics.Stopwatch]::StartNew()
  $process = Start-Browser $Path $ProfileDir @()
  while ($watch.ElapsedMilliseconds -lt 30000) {
    $process.Refresh()
    if ($process.HasExited) { break }
    if ($process.MainWindowHandle -ne [IntPtr]::Zero) { break }
    Start-Sleep -Milliseconds 15
  }
  $ms = $watch.ElapsedMilliseconds
  Start-Sleep -Seconds 3
  Stop-Profile $ProfileDir
  return $ms
}

function Measure-Memory([string]$Path, [string]$ProfileDir, [int]$Tabs) {
  $null = Start-Browser $Path $ProfileDir ($Urls | Select-Object -First $Tabs)
  Start-Sleep -Seconds $SettleSeconds
  $needle = [regex]::Escape($ProfileDir)
  $ids = Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $needle } | Select-Object -ExpandProperty ProcessId
  $processes = $ids | ForEach-Object { Get-Process -Id $_ -ErrorAction SilentlyContinue }
  $result = [ordered]@{
    tabs          = $Tabs
    processes     = @($processes).Count
    privateMB     = [math]::Round((($processes | Measure-Object PrivateMemorySize64 -Sum).Sum) / 1MB)
    workingSetMB  = [math]::Round((($processes | Measure-Object WorkingSet64 -Sum).Sum) / 1MB)
  }
  Stop-Profile $ProfileDir
  return $result
}

function Test-Browser([string]$Name, [string]$Path) {
  $profileDir = Join-Path $env:TEMP "bench-$Name-$(Get-Random)"
  New-Item -ItemType Directory -Force $profileDir | Out-Null
  Write-Host "[$Name] first start (creates profile, not measured)"
  $null = Start-Browser $Path $profileDir @()
  Start-Sleep -Seconds 40      # our browser downloads and compiles its filter lists once
  Stop-Profile $profileDir
  $startup = @()
  for ($i = 1; $i -le $StartupRuns; $i++) { $startup += Measure-Startup $Path $profileDir; Write-Host "[$Name] startup run $i : $($startup[-1]) ms" }
  $memory = @()
  foreach ($tabs in 1, 5, 10, 20) { $memory += Measure-Memory $Path $profileDir $tabs; Write-Host "[$Name] $tabs tabs: $($memory[-1].privateMB) MB private, $($memory[-1].processes) processes" }
  Stop-Profile $profileDir
  Remove-Item -Recurse -Force $profileDir -ErrorAction SilentlyContinue
  $sorted = $startup | Sort-Object
  return [ordered]@{
    version           = (Get-Item $Path).VersionInfo.ProductVersion
    startupMsRuns     = $startup
    startupMsMedian   = $sorted[[int][math]::Floor($sorted.Count / 2)]
    memory            = $memory
  }
}

$report = [ordered]@{
  date     = (Get-Date).ToString('s')
  machine  = "$((Get-CimInstance Win32_Processor).Name.Trim()), $([math]::Round((Get-CimInstance Win32_ComputerSystem).TotalPhysicalMemory / 1GB)) GB RAM, $((Get-CimInstance Win32_OperatingSystem).Caption)"
  method   = "Fresh temporary profile per browser. Startup: time from process creation until the main window handle exists, $StartupRuns warm starts. Memory: sum of private bytes of all processes of the instance $SettleSeconds s after launching with N identical Wikipedia URLs."
  browser  = if ($Browsers -ne 'edge') { Test-Browser 'opennull' $Exe } else { $null }
  edge     = if ($Browsers -eq 'opennull') { $null } elseif (Test-Path $Edge) { Test-Browser 'edge' $Edge } else { 'Microsoft Edge not found' }
}
$report | ConvertTo-Json -Depth 6 | Out-File -Encoding utf8 $Out
Write-Host "written: $Out"
