$ErrorActionPreference = 'Stop'
$folder = Join-Path $env:LOCALAPPDATA 'LocalJam'
$exe = Join-Path $folder 'LocalJamHelper.exe'
Get-Process LocalJamHelper -ErrorAction SilentlyContinue | Where-Object Path -eq $exe | ForEach-Object { $_.Kill(); $_.WaitForExit() }
Remove-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' LocalJamHelper -ErrorAction SilentlyContinue
foreach ($file in $exe, (Join-Path $folder 'token.txt')) { if (Test-Path $file) { Remove-Item $file } }
if ((Test-Path $folder) -and -not (Get-ChildItem $folder -Force)) { Remove-Item $folder }

spicetify config extensions localjam.js-
spicetify apply
$file = Join-Path (Split-Path (spicetify -c)) 'Extensions\localjam.js'
if (Test-Path $file) { Remove-Item $file }
