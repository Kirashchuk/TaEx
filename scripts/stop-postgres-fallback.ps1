$ErrorActionPreference = "Stop"

$runtime = Join-Path $PSScriptRoot "..\.runtime"
$data = Join-Path $runtime "postgres-data"
$bin = Get-ChildItem "$env:ProgramFiles\PostgreSQL" -Directory -ErrorAction Stop |
  Sort-Object { [int]$_.Name } -Descending |
  ForEach-Object { Join-Path $_.FullName "bin" } |
  Where-Object { Test-Path (Join-Path $_ "pg_ctl.exe") } |
  Select-Object -First 1

if ((Test-Path (Join-Path $data "PG_VERSION")) -and $bin) {
  & (Join-Path $bin "pg_ctl.exe") -D $data stop -m fast
}
