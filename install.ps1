# relativity installer for Windows (PowerShell) — no Git, no clone, no Git Bash.
#
#   irm https://raw.githubusercontent.com/relativityAI/relativity-markets/main/install.ps1 | iex
#
# From a checkout, run it directly (powershell -File install.ps1) to use the
# repo's own files instead of downloading. Re-running is safe.
$ErrorActionPreference = 'Stop'
$Base = if ($env:RELATIVITY_RAW_BASE) { $env:RELATIVITY_RAW_BASE } else { 'https://raw.githubusercontent.com/relativityAI/relativity-markets/main' }

# --- theme (the app's palette — client/src/index.css) ----------------------
$UseColor = -not $env:NO_COLOR -and -not [Console]::IsOutputRedirected
function C([string]$Text, [ConsoleColor]$Color) {
  if ($UseColor) { Write-Host $Text -ForegroundColor $Color } else { Write-Host $Text }
}
function Step-Ok([string]$Text) { C "  + $Text" 'Green' }
function Step-Info([string]$Text) { C "  . $Text" 'Cyan' }

# docker-pull-style bar driven by WebClient's real byte progress.
function Get-RelFile([string]$Url, [string]$Out, [string]$Label) {
  if (-not $UseColor) { Invoke-WebRequest -UseBasicParsing $Url -OutFile $Out; return }
  $client = New-Object System.Net.WebClient
  $state = @{ pct = -1 }
  $client.add_DownloadProgressChanged({
      param($s, $e)
      if ($e.ProgressPercentage -ne $script:state.pct) {
        $script:state.pct = $e.ProgressPercentage
        $bar = ('#' * [int]($e.ProgressPercentage * 28 / 100)).PadRight(28, '-')
        Write-Host ("`r  [{0}] {1,3}% {2}" -f $bar, $e.ProgressPercentage, $script:Label) -NoNewline -ForegroundColor Cyan
      }
    })
  $script:state = $state
  $script:Label = $Label
  try { $client.DownloadFile($Url, $Out) } finally { $client.Dispose() }
  Write-Host ''
}

function Show-Banner {
  # The art is 75 columns wide — narrower than that and it wraps and shreds,
  # so skip it and let the plain-text line below carry the name.
  $width = 80
  try { $w = $Host.UI.RawUI.WindowSize.Width; if ($w -gt 0) { $width = $w } } catch { }
  if ($width -lt 75) { return }
  C @'
 ██████╗ ███████╗██╗      █████╗ ████████╗██╗██╗   ██╗██╗████████╗██╗   ██╗
 ██╔══██╗██╔════╝██║     ██╔══██╗╚══██╔══╝██║██║   ██║██║╚══██╔══╝╚██╗ ██╔╝
 ██████╔╝█████╗  ██║     ███████║   ██║   ██║██║   ██║██║   ██║    ╚████╔╝
 ██╔══██╗██╔══╝  ██║     ██╔══██║   ██║   ██║╚██╗ ██╔╝██║   ██║     ╚██╔╝
 ██║  ██║███████╗███████╗██║  ██║   ██║   ██║ ╚████╔╝ ██║   ██║      ██║
 ╚═╝  ╚═╝╚══════╝╚══════╝╚═╝  ╚═╝   ╚═╝   ╚═╝  ╚═══╝  ╚═╝   ╚═╝      ╚═╝

 ███╗   ███╗ █████╗ ██████╗ ██╗  ██╗███████╗████████╗███████╗
 ████╗ ████║██╔══██╗██╔══██╗██║ ██╔╝██╔════╝╚══██╔══╝██╔════╝
 ██╔████╔██║████████║██████╔╝█████╔╝ █████╗     ██║   ███████╗
 ██║╚██╔╝██║██╔══██║██╔══██╗██╔═██╗ ██╔══╝     ██║   ╚════██║
 ██║ ╚═╝ ██║██║  ██║██║  ██║██║  ██╗███████╗   ██║   ███████║
 ╚═╝     ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚═╝  ╚═╝╚══════╝   ╚═╝   ╚══════╝
'@ 'Cyan'
}
Show-Banner
C ''
C '  Relativity Markets   local investment-research platform' 'White'
C "  $Base" 'DarkGray'
C ''

# --- Docker (Desktop with the Compose plugin) ------------------------------
if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
  throw 'Docker is required to run Relativity. Install Docker Desktop: https://docs.docker.com/get-docker/'
}
docker compose version *> $null
if ($LASTEXITCODE -ne 0) { throw 'Docker Compose is missing — update Docker Desktop, then re-run this installer.' }
docker info *> $null
if ($LASTEXITCODE -ne 0) { throw 'Docker is not running — start Docker Desktop, then re-run this installer.' }

# --- Files: checkout when present, otherwise download ----------------------
$Dir = Join-Path $env:LOCALAPPDATA 'relativity'
$Root = $PSScriptRoot
if ($Root -and (Test-Path (Join-Path $Root 'docker-compose.yml')) -and (Test-Path (Join-Path $Root 'bin\relativity-run.ps1'))) {
  # Checkout: use the repo files in place — `git pull` keeps them fresh.
  $Bin = Join-Path $Root 'bin'
  Step-Ok "Using the checkout at $Root"
} else {
  $Bin = Join-Path $Dir 'bin'
  New-Item -ItemType Directory -Force -Path $Bin | Out-Null
  # Pre-create the data dir as this user — Docker would create it root-owned.
  New-Item -ItemType Directory -Force -Path (Join-Path $Dir 'services\data') | Out-Null
  Step-Info "Downloading Relativity to $Dir ..."
  Get-RelFile "$Base/docker-compose.yml" (Join-Path $Dir 'docker-compose.yml') 'docker-compose.yml'
  Get-RelFile "$Base/bin/relativity.cmd" (Join-Path $Bin 'relativity.cmd') 'bin\relativity.cmd'
  Get-RelFile "$Base/bin/relativity-run.ps1" (Join-Path $Bin 'relativity-run.ps1') 'bin\relativity-run.ps1'
  Get-RelFile "$Base/bin/relativity-logon.cmd" (Join-Path $Bin 'relativity-logon.cmd') 'bin\relativity-logon.cmd'
}

# --- Put `relativity` on the user PATH ------------------------------------
$UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
if (($UserPath -split ';') -notcontains $Bin) {
  [Environment]::SetEnvironmentVariable('Path', $(if ($UserPath) { $UserPath.TrimEnd(';') + ';' + $Bin } else { $Bin }), 'User')
  Step-Ok "Added $Bin to your PATH."
} else {
  Step-Ok 'relativity command is already installed.'
}

# --- Shell completion (TAB after `relativity ` lists our subcommands) ------
$Completion = @'
# Relativity completion — sourced by your PowerShell profile.
Register-ArgumentCompleter -Native -CommandName relativity -ScriptBlock {
  param($wordToComplete, $commandAst, $cursorPosition)
  $cmds = 'up stop update uninstall status health doctor logs backup restore version dashboard service help'
  if ($commandAst.CommandElements.Count -eq 2) {
    $cmds -split ' ' | Where-Object { $_ -like "$wordToComplete*" } |
      ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
  } elseif ($commandAst.CommandElements[1].ToString() -eq 'service') {
    'install uninstall status start stop' -split ' ' | Where-Object { $_ -like "$wordToComplete*" } |
      ForEach-Object { [System.Management.Automation.CompletionResult]::new($_, $_, 'ParameterValue', $_) }
  }
}
'@
$ProfileDir = Split-Path -Parent $PROFILE
if ($ProfileDir -and -not (Test-Path $ProfileDir)) { New-Item -ItemType Directory -Force -Path $ProfileDir | Out-Null }
if ($PROFILE -and (Test-Path $PROFILE)) {
  if (-not (Select-String -Path $PROFILE -Pattern 'Register-ArgumentCompleter -Native -CommandName relativity' -Quiet)) {
    Add-Content -Path $PROFILE -Value "`n# relativity completion`n$Completion"
    Step-Ok "TAB completion enabled in $PROFILE (restart your terminal to use it)"
  }
}

C ''
C '+ Done' 'Cyan'
C '  Open a NEW terminal and type:  relativity' 'White'
C ''
C '  relativity          opens your browser at http://127.0.0.1:7649' 'Gray'
C '  relativity stop     stops the stack (and any local dev server)' 'Gray'
C '  relativity status   is it up? (+ uptime, cpu, memory)' 'Gray'
C '  relativity doctor   diagnose docker / image / port problems' 'Gray'
C '  relativity help     all commands' 'Gray'
C ''
C '  First run downloads the Docker images — a few minutes.' 'DarkGray'
