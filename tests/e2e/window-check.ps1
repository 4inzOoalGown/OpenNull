# Checks the real native window of the packaged browser, which the in-process tests cannot see:
#   1. takes a screenshot of the whole window (title bar buttons, tab strip, toolbar, page)
#   2. drags the window by its tab strip with real mouse input and verifies that it moved
#
#   powershell -ExecutionPolicy Bypass -File tests\e2e\window-check.ps1 -Exe <path to OpenNull.exe> -Out .e2e-tmp\window.png
#
# The script moves the mouse pointer for about one second.
param([Parameter(Mandatory = $true)][string]$Exe, [string]$Out = 'window.png')
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class Native {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left, Top, Right, Bottom; }
  [DllImport("user32.dll")] public static extern bool SetProcessDPIAware();
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hWnd, out RECT rect);
  [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr hWnd);
  [DllImport("user32.dll")] public static extern bool SetCursorPos(int x, int y);
  [DllImport("user32.dll")] public static extern void mouse_event(uint flags, uint dx, uint dy, uint data, UIntPtr extra);
}
'@
[Native]::SetProcessDPIAware() | Out-Null

$profileDir = Join-Path $env:TEMP "windowcheck-$(Get-Random)"
$process = Start-Process -FilePath $Exe -ArgumentList "--user-data-dir=`"$profileDir`"", '--no-session-restore' -PassThru
try {
  $deadline = (Get-Date).AddSeconds(30)
  do { Start-Sleep -Milliseconds 200; $process.Refresh() } while ($process.MainWindowHandle -eq [IntPtr]::Zero -and (Get-Date) -lt $deadline)
  if ($process.MainWindowHandle -eq [IntPtr]::Zero) { throw 'no main window' }
  Start-Sleep -Seconds 5
  $handle = $process.MainWindowHandle
  [Native]::SetForegroundWindow($handle) | Out-Null
  Start-Sleep -Milliseconds 700

  $rect = New-Object Native+RECT
  [Native]::GetWindowRect($handle, [ref]$rect) | Out-Null
  $width = $rect.Right - $rect.Left; $height = $rect.Bottom - $rect.Top
  $bitmap = New-Object System.Drawing.Bitmap $width, $height
  $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
  $graphics.CopyFromScreen($rect.Left, $rect.Top, 0, 0, $bitmap.Size)
  $bitmap.Save($Out, [System.Drawing.Imaging.ImageFormat]::Png)
  $graphics.Dispose(); $bitmap.Dispose()
  "screenshot: $Out (${width}x${height})"

  # Drag by the empty part of the tab strip (left of the window buttons).
  $startX = $rect.Left + [int]($width * 0.6); $startY = $rect.Top + 18
  [Native]::SetCursorPos($startX, $startY) | Out-Null; Start-Sleep -Milliseconds 150
  [Native]::mouse_event(0x0002, 0, 0, 0, [UIntPtr]::Zero)   # left button down
  for ($i = 1; $i -le 12; $i++) { [Native]::SetCursorPos($startX + $i * 8, $startY + $i * 6) | Out-Null; Start-Sleep -Milliseconds 25 }
  [Native]::mouse_event(0x0004, 0, 0, 0, [UIntPtr]::Zero)   # left button up
  Start-Sleep -Milliseconds 500
  $after = New-Object Native+RECT
  [Native]::GetWindowRect($handle, [ref]$after) | Out-Null
  $dx = $after.Left - $rect.Left; $dy = $after.Top - $rect.Top
  "window moved by: $dx, $dy (expected about 96, 72)"
  if ([math]::Abs($dx) -lt 40 -or [math]::Abs($dy) -lt 30) { "RESULT: DRAG FAILED" } else { "RESULT: drag works" }
}
finally {
  $needle = [regex]::Escape($profileDir)
  Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match $needle } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
  Start-Sleep -Seconds 1
  Remove-Item -Recurse -Force $profileDir -ErrorAction SilentlyContinue
}
