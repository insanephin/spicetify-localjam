param([switch]$Guest)
$ErrorActionPreference = 'Stop'

if (-not (Get-Command spicetify -ErrorAction SilentlyContinue)) { throw 'Spicetify is not installed: https://spicetify.app' }

$source = $PSScriptRoot
$download = $null
if (-not $source -or -not ((Test-Path (Join-Path $source 'dist\localjam.js')) -or (Test-Path (Join-Path $source 'localjam.js')))) {
	Write-Host 'Downloading the latest LocalJam release...'
	$source = $download = Join-Path ([IO.Path]::GetTempPath()) "LocalJam-$([guid]::NewGuid())"
	New-Item -ItemType Directory $download | Out-Null
	$zip = Join-Path $download 'localjam.zip'
	Invoke-WebRequest 'https://github.com/insanephin/spicetify-localjam/releases/latest/download/localjam.zip' -UseBasicParsing -OutFile $zip
	Expand-Archive $zip $download
}
$extension = Join-Path $source 'dist\localjam.js'
if (-not (Test-Path $extension)) { $extension = Join-Path $source 'localjam.js' }
$helperSource = Join-Path $source 'helper\LocalJamHelper.cs'
$code = [IO.File]::ReadAllText($extension)

if (-not $Guest -and (Test-Path $helperSource)) {
	$folder = Join-Path $env:LOCALAPPDATA 'LocalJam'
	$exe = Join-Path $folder 'LocalJamHelper.exe'
	New-Item -ItemType Directory -Force $folder | Out-Null
	Get-Process LocalJamHelper -ErrorAction SilentlyContinue | Where-Object Path -eq $exe | ForEach-Object { $_.Kill(); $_.WaitForExit() }

	$csc = 'Framework64', 'Framework' | ForEach-Object { "$env:WINDIR\Microsoft.NET\$_\v4.0.30319\csc.exe" } | Where-Object { Test-Path $_ } | Select-Object -First 1
	& $csc /nologo /target:winexe /optimize "/out:$exe" $helperSource
	if ($LASTEXITCODE) { throw 'The helper could not be built.' }

	$bytes = New-Object byte[] 32
	[Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($bytes)
	$token = -join ($bytes | ForEach-Object { $_.ToString('x2') })
	[IO.File]::WriteAllText((Join-Path $folder 'token.txt'), $token)
	$code = $code.Replace('__LOCALJAM_TOKEN__', $token)

	Set-ItemProperty 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Run' LocalJamHelper "`"$exe`""
	Start-Process $exe
}
if ($download) { Remove-Item $download -Recurse -Force }

$target = Join-Path (Split-Path (spicetify -c)) 'Extensions'
New-Item -ItemType Directory -Force $target | Out-Null
[IO.File]::WriteAllText((Join-Path $target 'localjam.js'), $code)
spicetify config extensions localjam.js
spicetify apply
