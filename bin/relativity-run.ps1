# relativity — Windows launcher (no Git Bash). Invoked by relativity.cmd.
#   relativity            start: refresh the app image, start the stack and
#                         open http://127.0.0.1:7649 once it is healthy
#   relativity status      is it up? (+ /health with process resource usage)
#   relativity doctor      diagnose docker / image / port / data problems
#   relativity logs [args] docker compose logs (e.g. -f --tail 100)
#   relativity backup      archive services\data to %HOME%\relativity-backups
#   relativity restore f   restore a backup archive
#   relativity update      refresh the stack definition + pull all images
#   relativity dashboard   open the browser
#   relativity version     app image version
#   relativity service install|uninstall|status|start|stop
#                         run at logon (Scheduled Task)
#   relativity stop        stop the stack
#   relativity uninstall   stop + remove the command (your data is kept)
param(
  [string]$Command = 'up',
  [Parameter(ValueFromRemainingArguments = $true)][string[]]$Rest
)

$Url = 'http://127.0.0.1:7649'
$Image = 'ghcr.io/relativityai/relativity-markets:latest'
# Script lives in <root>\bin — root holds docker-compose.yml (checkout or
# %LOCALAPPDATA%\relativity), mirroring bin/relativity on Unix.
$Root = Split-Path -Parent $PSScriptRoot
$ComposeFile = Join-Path $Root 'docker-compose.yml'

function Test-Healthy {
  try {
    Invoke-WebRequest -UseBasicParsing -TimeoutSec 2 "$Url/health" | Out-Null
    return $true
  } catch {
    return $false
  }
}

function Open-Browser {
  # The logon task starts the app headless — no browser tab per boot.
  if ($env:RELATIVITY_NO_BROWSER -ne '1') { Start-Process $Url }
}

function Wait-And-Open {
  for ($i = 0; $i -lt 300; $i++) {
    if (Test-Healthy) { Open-Browser; return }
    Start-Sleep -Seconds 1
  }
  Write-Warning "App did not become healthy at $Url"
}

function Require-Docker {
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Docker is required. Install: https://docs.docker.com/get-docker/ — then re-run the installer.'
  }
  docker compose version *> $null
  if ($LASTEXITCODE -ne 0) { throw 'Docker Compose plugin missing — update Docker Desktop.' }
  if (-not (Test-Path $ComposeFile)) { throw "Missing $ComposeFile — re-run the installer." }
}

switch ($Command) {
  'up' {
    Require-Docker
    # Nothing starts Docker Desktop for you — a fresh shell and the logon
    # task both land here. Boot it and wait for the daemon.
    docker info *> $null
    if ($LASTEXITCODE -ne 0) {
      $dd = 'C:\Program Files\Docker\Docker\Docker Desktop.exe'
      if (Test-Path $dd) {
        Write-Host 'Starting Docker Desktop...'
        Start-Process $dd
        for ($i = 0; $i -lt 90; $i++) {
          docker info *> $null
          if ($LASTEXITCODE -eq 0) { break }
          Start-Sleep -Seconds 1
        }
      }
    }
    docker info *> $null
    if ($LASTEXITCODE -ne 0) {
      throw "Docker isn't running. Start Docker Desktop, then re-run: relativity"
    }
    # Refresh the app image BEFORE anything else, so every invocation picks up
    # the newest published build.
    docker image inspect $Image *> $null
    if ($LASTEXITCODE -ne 0) { Write-Host '(first run downloads the Docker images — a few minutes)' }
    Write-Host 'Checking for updates...'
    docker compose -f $ComposeFile pull app
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Could not check for updates — starting with the local image.' }

    $latest = docker image inspect $Image -f '{{.Id}}' 2>$null
    $running = docker compose -f $ComposeFile ps -q app 2>$null

    if ($running -and (Test-Healthy)) {
      $current = docker inspect -f '{{.Image}}' $running 2>$null
      if ($latest -and $current -and ($current -ne $latest)) {
        Write-Host 'Update available — restarting the app with the latest image...'
        docker compose -f $ComposeFile up -d --no-deps --force-recreate app
        Wait-And-Open
      } else {
        Write-Host "Relativity is already running: $Url"
        Open-Browser
      }
      exit 0
    }

    Write-Host "Starting Relativity: $Url"
    # Pre-create the data dir as this user — Docker would create it root-owned
    # and the container (uid 1000) could not write its database.
    New-Item -ItemType Directory -Force -Path (Join-Path $Root 'services\data') | Out-Null
    docker compose -f $ComposeFile up -d
    Wait-And-Open
    Write-Host 'Stop it with:  relativity stop'
  }

  'stop' {
    Require-Docker
    Write-Host 'Stopping Relativity...'
    docker compose -f $ComposeFile down
    Write-Host 'Stopped.'
  }

  'update' {
    Require-Docker
    if (Test-Path (Join-Path $Root '.git')) {
      Write-Host 'Checkout install — update the files with: git pull'
    } else {
      $Base = if ($env:RELATIVITY_RAW_BASE) { $env:RELATIVITY_RAW_BASE } else { 'https://raw.githubusercontent.com/relativityAI/relativity-markets/main' }
      try {
        Invoke-WebRequest -UseBasicParsing "$Base/docker-compose.yml" -OutFile "$ComposeFile.new" -ErrorAction Stop
        Move-Item -Force "$ComposeFile.new" $ComposeFile
        Write-Host 'Stack definition refreshed.'
      } catch {
        Write-Warning 'Could not refresh the stack definition — using the local copy.'
        Remove-Item -Force "$ComposeFile.new" -ErrorAction SilentlyContinue
      }
    }
    Write-Host 'Pulling the latest images...'
    docker compose -f $ComposeFile pull
    if ($LASTEXITCODE -ne 0) { Write-Warning 'Pull failed (offline?) — continuing with local images.' }
    # Only bring the stack up if it was already running: update, don't start.
    $running = docker compose -f $ComposeFile ps -aq 2>$null
    if ($running) {
      docker compose -f $ComposeFile up -d
      Write-Host "Relativity updated: $Url"
    } else {
      Write-Host 'Images updated. Start with:  relativity'
    }
  }

  'uninstall' {
    if (Get-Command docker -ErrorAction SilentlyContinue) {
      docker compose -f $ComposeFile down 2>$null
    }
    $Bin = $PSScriptRoot
    $UserPath = [Environment]::GetEnvironmentVariable('Path', 'User')
    if ($UserPath) {
      $kept = ($UserPath -split ';' | Where-Object { $_ -and $_.TrimEnd('\') -ne $Bin }) -join ';'
      [Environment]::SetEnvironmentVariable('Path', $kept, 'User')
      Write-Host 'Removed the PATH entry the installer added.'
    }
    if (Test-Path (Join-Path $Root '.git')) {
      Write-Host "Left $Root untouched (checkout — your files and data stay)."
    } else {
      Remove-Item -Recurse -Force $Bin -ErrorAction SilentlyContinue
      Remove-Item -Force $ComposeFile -ErrorAction SilentlyContinue
      if (Test-Path (Join-Path $Root 'services\data')) {
        Write-Host "Kept your data: $(Join-Path $Root 'services\data')"
      } else {
        Remove-Item -Recurse -Force (Join-Path $Root 'services') -ErrorAction SilentlyContinue
      }
      # Non-recursive: succeeds only when nothing (e.g. your data) is left.
      Remove-Item -Force $Root -ErrorAction SilentlyContinue
    }
    Write-Host 'Relativity uninstalled.'
  }

  'status' {
    if (Test-Healthy) {
      Write-Host "Relativity is running at $Url"
      (Invoke-WebRequest -UseBasicParsing "$Url/health").Content
      Write-Host ''
    } else {
      Write-Host "Relativity is not running at $Url"
      Write-Host 'Start it with:  relativity'
      exit 1
    }
  }

  'health' {
    if (Test-Healthy) {
      Write-Host "Relativity is running at $Url"
      (Invoke-WebRequest -UseBasicParsing "$Url/health").Content
      Write-Host ''
    } else {
      Write-Host "Relativity is not running at $Url"
      Write-Host 'Start it with:  relativity'
      exit 1
    }
  }

  'version' {
    $id = docker image inspect $Image -f '{{.Id}} ({{.Created}})' 2>$null
    if ($id) { Write-Host "app image: $id" }
    else { Write-Host 'app image: not pulled yet — run: relativity' }
  }

  'dashboard' {
    if (Test-Healthy) { Start-Process $Url }
    else {
      Write-Host "Not running at $Url — start it first: relativity"
      exit 1
    }
  }

  'doctor' {
    $fail = $false
    function Step($Label, $Ok, $Fix) {
      if ($Ok) { Write-Host ('  ok      ' + $Label) }
      else {
        Write-Host ('  FAILED  ' + $Label)
        Write-Host ('          → ' + $Fix)
        $script:fail = $true
      }
    }
    Step 'docker installed' ([bool](Get-Command docker -ErrorAction SilentlyContinue)) 'install: https://docs.docker.com/get-docker/'
    docker compose version *> $null
    Step 'docker compose' ($LASTEXITCODE -eq 0) 'update Docker Desktop (it ships the compose plugin)'
    docker info *> $null
    Step 'docker daemon running' ($LASTEXITCODE -eq 0) 'start Docker Desktop'
    Step 'compose file' (Test-Path $ComposeFile) 're-run the installer'
    docker image inspect $Image *> $null
    Step 'app image pulled' ($LASTEXITCODE -eq 0) 'run: relativity (first run pulls it)'
    $data = Join-Path $Root 'services\data'
    $writable = $false
    if (Test-Path $data) {
      try { $t = Join-Path $data '.wtest'; New-Item -ItemType File -Force $t | Out-Null; Remove-Item $t -Force; $writable = $true } catch { $writable = $false }
    }
    Step 'data dir writable' $writable "create or fix: $data"
    if (Test-Healthy) { Step 'app healthy at $Url' $true '' }
    else {
      $conn = Get-NetTCPConnection -LocalPort 7649 -State Listen -ErrorAction SilentlyContinue
      if ($conn) { Step 'app on port 7649' $false 'another process owns :7649 — stop it, then: relativity' }
      else { Write-Host '  note    app is not running — start it with: relativity' }
    }
    if ($fail) {
      Write-Host 'Fix the FAILED items above, then re-run: relativity doctor'
      exit 1
    }
    Write-Host 'All checks passed.'
  }

  'logs' {
    Require-Docker
    docker compose -f $ComposeFile logs @Rest
  }

  'backup' {
    Require-Docker
    $dest = Join-Path $HOME 'relativity-backups'
    New-Item -ItemType Directory -Force -Path $dest | Out-Null
    $file = Join-Path $dest ("relativity-{0:yyyyMMdd-HHmmss}.zip" -f (Get-Date))
    # Windows: stop first for a consistent snapshot (no live-database copy
    # path here) — the stack restarts afterwards if it was running.
    $wasRunning = [bool](docker compose -f $ComposeFile ps -q app 2>$null)
    if ($wasRunning) {
      Write-Host 'Stopping briefly for a consistent snapshot...'
      docker compose -f $ComposeFile down
    }
    Compress-Archive -Path (Join-Path $Root 'services\data') -DestinationPath $file -Force
    if ($wasRunning) { docker compose -f $ComposeFile up -d }
    Write-Host "Backup:   $file"
    Write-Host "Restore:  relativity restore $file"
  }

  'restore' {
    Require-Docker
    $file = if ($Rest.Count) { $Rest[0] } else { '' }
    if (-not $file -or -not (Test-Path $file)) { throw 'usage: relativity restore <archive.zip>' }
    $ans = Read-Host "Replace current data with $file? Current data is kept as services\data.prev.<timestamp>. [y/N]"
    if ($ans -notmatch '^(y|yes)$') { Write-Host 'Cancelled.'; exit 1 }
    docker compose -f $ComposeFile down
    $ts = Get-Date -Format yyyyMMdd-HHmmss
    $data = Join-Path $Root 'services\data'
    if (Test-Path $data) { Move-Item $data "$data.prev.$ts" }
    Expand-Archive -Path $file -DestinationPath (Join-Path $Root 'services') -Force
    Write-Host "Restored. Previous data: services\data.prev.$ts (delete it when you're sure)."
    docker compose -f $ComposeFile up -d
  }

  'service' {
    $Sub = if ($Rest.Count) { $Rest[0] } else { 'status' }
    $Task = 'Relativity'
    switch ($Sub) {
      'install' {
        $logon = Join-Path $PSScriptRoot 'relativity-logon.cmd'
        # Inner quotes survive PS's native-arg marshalling so paths with
        # spaces stay one argument for schtasks.
        $tr = '"' + $logon + '"'
        schtasks /Create /TN $Task /TR $tr /SC ONLOGON /F | Out-Null
        if ($LASTEXITCODE -ne 0) {
          throw 'schtasks failed — copy relativity-logon.cmd into shell:startup instead (Task Scheduler → Create Task → At logon).'
        }
        Write-Host 'Installed — Relativity starts at logon (Scheduled Task).'
      }
      'uninstall' {
        schtasks /Delete /TN $Task /F 2>$null | Out-Null
        Write-Host 'Service removed. The app keeps running — stop it with: relativity stop'
      }
      'status' {
        schtasks /Query /TN $Task *> $null
        if ($LASTEXITCODE -eq 0) { Write-Host 'service: installed (starts at logon)' }
        else { Write-Host 'service: not installed  →  relativity service install' }
        if (Test-Healthy) { Write-Host "app:     running at $Url" }
        else { Write-Host 'app:     not running  →  relativity' }
      }
      'start' {
        schtasks /Run /TN $Task | Out-Null
        Write-Host 'Starting (async) — check with: relativity status'
      }
      'stop' {
        schtasks /End /TN $Task 2>$null | Out-Null
        docker compose -f $ComposeFile down
        Write-Host 'Service stopped (it will start again at next logon).'
      }
      default { throw 'usage: relativity service [install|uninstall|status|start|stop]' }
    }
  }

  default {
    Write-Error 'usage: relativity [up|stop|update|uninstall|status|doctor|logs|backup|restore|version|dashboard|service install|service uninstall|service status|service start|service stop]'
    exit 1
  }
}
