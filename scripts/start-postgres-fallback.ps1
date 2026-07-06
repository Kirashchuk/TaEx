$ErrorActionPreference = "Stop"

$port = if ($env:TEMPLARS_POSTGRES_PORT) { [int]$env:TEMPLARS_POSTGRES_PORT } else { 55432 }
$runtime = Join-Path $PSScriptRoot "..\.runtime"
$data = Join-Path $runtime "postgres-data"
$passwordFile = Join-Path $runtime "postgres.password"
$envFile = Join-Path $runtime "postgres.env"
$log = Join-Path $runtime "postgres.log"
$bin = Get-ChildItem "$env:ProgramFiles\PostgreSQL" -Directory -ErrorAction Stop |
  Sort-Object { [int]$_.Name } -Descending |
  ForEach-Object { Join-Path $_.FullName "bin" } |
  Where-Object { Test-Path (Join-Path $_ "initdb.exe") } |
  Select-Object -First 1

if (-not $bin) { throw "PostgreSQL binaries were not found under Program Files" }
New-Item -ItemType Directory -Force -Path $runtime | Out-Null

if (-not (Test-Path (Join-Path $data "PG_VERSION"))) {
  $bytes = New-Object byte[] 36
  $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
  $rng.GetBytes($bytes)
  $rng.Dispose()
  $password = [Convert]::ToBase64String($bytes)
  [IO.File]::WriteAllText($passwordFile, $password)
  & (Join-Path $bin "initdb.exe") --pgdata=$data --username=templars --pwfile=$passwordFile --auth-host=scram-sha-256 --auth-local=trust --encoding=UTF8 --no-locale
  if ($LASTEXITCODE -ne 0) { throw "initdb failed" }
}

$password = [IO.File]::ReadAllText($passwordFile).Trim()
$ready = & (Join-Path $bin "pg_isready.exe") -h 127.0.0.1 -p $port 2>$null
if ($LASTEXITCODE -ne 0) {
  & (Join-Path $bin "pg_ctl.exe") -D $data -l $log -o "-p $port -h 127.0.0.1" start
  if ($LASTEXITCODE -ne 0) { throw "postgres fallback failed to start" }
}

$env:PGPASSWORD = $password
[string]$exists = & (Join-Path $bin "psql.exe") -h 127.0.0.1 -p $port -U templars -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname='templars'"
if ($exists.Trim() -ne "1") {
  & (Join-Path $bin "createdb.exe") -h 127.0.0.1 -p $port -U templars templars
  if ($LASTEXITCODE -ne 0) { throw "database creation failed" }
}
Remove-Item Env:PGPASSWORD

$encoded = [uri]::EscapeDataString($password)
[IO.File]::WriteAllText($envFile, "DATABASE_URL=postgres://templars:$encoded@127.0.0.1:$port/templars`n")
Write-Output "PostgreSQL fallback is ready on 127.0.0.1:$port. Runtime environment: $envFile"
