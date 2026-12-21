# data-api/js is the source of truth. public/js/data is generated; do not edit it.
$ErrorActionPreference = 'Stop'
$repo = Split-Path -Parent $PSScriptRoot
$source = Join-Path $repo 'data-api/js'
$target = Join-Path $repo 'public/js/data'
[IO.Directory]::CreateDirectory($target) | Out-Null
Get-ChildItem -LiteralPath $source -Filter '*.js' -File | ForEach-Object {
    [IO.File]::Copy($_.FullName, (Join-Path $target $_.Name), $true)
}
Write-Output 'Synced data-api/js to public/js/data (source unchanged).'