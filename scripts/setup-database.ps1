# Creates the tables and loads the catalogue into a Neon database.
# WARNING: the seed deletes everything already in that database.
# The connection string is typed at a hidden prompt, so it is never saved to a file or shell history.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

$secure = Read-Host "Paste the Neon connection string (input is hidden)" -AsSecureString
$url = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim().Trim('"').Trim("'")

if ($url -notmatch '^postgres(ql)?://[^@]+@[^/]+\.neon\.tech[:/]') {
    Write-Host "That is not a Neon connection string (expected postgresql://...neon.tech/...). Nothing was changed." -ForegroundColor Red
    exit 1
}
# Migrations need the direct host, so drop the pooler suffix if it was copied.
$url = $url -replace '-pooler(\.[^@/]*neon\.tech)', '$1'

$previous = $env:DATABASE_URL
try {
    $env:DATABASE_URL = $url
    pnpm --filter "@lazaada/api" exec prisma migrate deploy
    if ($LASTEXITCODE -ne 0) { throw "Migration failed." }
    pnpm db:seed
    if ($LASTEXITCODE -ne 0) { throw "Seed failed." }
    Write-Host "Database is ready." -ForegroundColor Green
}
finally {
    $env:DATABASE_URL = $previous
}
