# Writes DATABASE_URL into .env from a hidden prompt, so the connection string (which contains a
# password) is never typed in the open, saved to shell history, or pasted into a chat.
# Creates .env from .env.example on first run. Leaves every other line untouched.
$ErrorActionPreference = "Stop"
Set-Location (Split-Path $PSScriptRoot -Parent)

if (-not (Test-Path ".env")) {
    Copy-Item ".env.example" ".env"
    Write-Host "Created .env from .env.example." -ForegroundColor Green
}

$secure = Read-Host "Paste the Neon DATABASE_URL (input is hidden)" -AsSecureString
$url = [Runtime.InteropServices.Marshal]::PtrToStringBSTR([Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)).Trim().Trim('"').Trim("'")

if ($url -notmatch '^postgres(ql)?://[^@]+@[^/]+/') {
    Write-Host "That does not look like a Postgres connection string (expected postgresql://user:pass@host/db). Nothing was changed." -ForegroundColor Red
    exit 1
}

# Make a Neon URL work for a single local dev server and the Prisma CLI: use the DIRECT endpoint (drop the
# -pooler suffix), require SSL, and drop channel_binding (Prisma's engine does not support it). This edits
# only the host and query string, never the password.
if ($url -match 'neon\.tech') {
    $url = $url -replace '-pooler(\.[^@/]*neon\.tech)', '$1'
    $base, $query = $url -split '\?', 2
    $params = [ordered]@{}
    if ($query) { foreach ($kv in ($query -split '&')) { if ($kv) { $k, $v = $kv -split '=', 2; $params[$k] = $v } } }
    $params.Remove('channel_binding')
    $params['sslmode'] = 'require'
    $qs = ($params.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" }) -join '&'
    $url = if ($qs) { "$base`?$qs" } else { $base }
}

$lines = Get-Content ".env"
$found = $false
$out = foreach ($line in $lines) {
    if ($line -match '^\s*DATABASE_URL\s*=') { $found = $true; "DATABASE_URL=$url" }
    else { $line }
}
if (-not $found) { $out = @("DATABASE_URL=$url") + $out }
# Write without a trailing newline flourish; keep UTF-8 without BOM so dotenv reads it cleanly.
[System.IO.File]::WriteAllLines((Resolve-Path ".env"), $out, (New-Object System.Text.UTF8Encoding($false)))
Write-Host "DATABASE_URL written to .env. The value was not displayed." -ForegroundColor Green
