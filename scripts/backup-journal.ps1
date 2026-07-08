# Backs up the matcher journal (.runtime/matcher-final.jsonl) — launch plan, Phase 5.
#
# The journal is the matcher's source of truth: on restart it verifies the SHA-256 hash
# chain and deterministically replays every accepted command to rebuild the book. Losing
# it means losing all resting orders (positions/collateral are on-chain and unaffected).
#
# Backups are timestamped, gzip-free plain copies (the file is JSONL, already small), kept
# under .runtime/journal-backups/. A companion .sha256 lets a restore verify integrity.
#
# Usage:
#   scripts/backup-journal.ps1            # one-off backup
#   scripts/backup-journal.ps1 -Prune 20  # keep only the 20 most recent backups
param(
  [int]$Prune = 0
)

$ErrorActionPreference = "Stop"
$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$runtime = Join-Path $root ".runtime"
$journal = if ($env:JOURNAL_PATH) { $env:JOURNAL_PATH } else { Join-Path $runtime "matcher-final.jsonl" }
$backupDir = Join-Path $runtime "journal-backups"

if (-not (Test-Path $journal)) { throw "Journal not found: $journal" }
New-Item -ItemType Directory -Force -Path $backupDir | Out-Null

$stamp = Get-Date -Format "yyyyMMdd-HHmmss"
$target = Join-Path $backupDir "matcher-final-$stamp.jsonl"
Copy-Item -Path $journal -Destination $target -Force
$hash = (Get-FileHash -Path $target -Algorithm SHA256).Hash
[IO.File]::WriteAllText("$target.sha256", "$hash  matcher-final-$stamp.jsonl`n")

$size = (Get-Item $target).Length
Write-Host "[ok] backed up journal -> $target ($size bytes, sha256 $($hash.Substring(0,16))...)" -ForegroundColor Green

if ($Prune -gt 0) {
  $backups = Get-ChildItem -Path $backupDir -Filter "matcher-final-*.jsonl" | Sort-Object LastWriteTime -Descending
  if ($backups.Count -gt $Prune) {
    $backups | Select-Object -Skip $Prune | ForEach-Object {
      Remove-Item $_.FullName -Force
      if (Test-Path "$($_.FullName).sha256") { Remove-Item "$($_.FullName).sha256" -Force }
      Write-Host "[--] pruned old backup $($_.Name)" -ForegroundColor Yellow
    }
  }
}
