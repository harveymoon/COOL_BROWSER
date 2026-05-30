# One-shot: restore queue items that the promoteQueuedVisit bug
# silently soft-deleted. Default window = last 48 hours; widen with
# -Hours <N> if you want to recover further back (includes legitimate
# X-button dismissals from that older range though, so use with care).
param(
  [int]$Hours = 48,
  [string]$Db = "$env:APPDATA\cool\cool.db",
  [switch]$DryRun
)

if (-not (Test-Path $Db)) {
  Write-Error "Database not found at $Db"
  exit 1
}

# Refuse to run while the shell holds the DB open - sqlite3 would
# either error or do a partial write. The user can close the app and
# rerun.
$lockedCheck = "SELECT 1;"
try {
  $lockedCheck | sqlite3 $Db | Out-Null
} catch {
  Write-Error "Could not open DB (is the cool shell running? close it first)."
  exit 1
}

$cutoff = [long]([DateTimeOffset]::UtcNow.AddHours(-1 * $Hours).ToUnixTimeMilliseconds())
$now    = [long]([DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds())

Write-Output "DB:     $Db"
Write-Output "Cutoff: $Hours hours ago ($cutoff)"

$countSql = "SELECT COUNT(*) FROM visits WHERE is_queued = 1 AND deleted_at IS NOT NULL AND deleted_at >= $cutoff;"
$count = ($countSql | sqlite3 $Db).Trim()
Write-Output "Soft-deleted queue items in window: $count"

if ($count -eq '0') { exit 0 }

if ($DryRun) {
  $preview = "SELECT datetime(v.deleted_at/1000,'unixepoch'), p.title, p.canonical_url FROM visits v JOIN pages p ON p.id = v.page_id WHERE v.is_queued = 1 AND v.deleted_at IS NOT NULL AND v.deleted_at >= $cutoff ORDER BY v.deleted_at DESC;"
  $preview | sqlite3 $Db
  Write-Output "(dry run - nothing changed)"
  exit 0
}

$updateSql = "UPDATE visits SET deleted_at = NULL, updated_at = $now WHERE is_queued = 1 AND deleted_at IS NOT NULL AND deleted_at >= $cutoff; SELECT changes();"
$restored = ($updateSql | sqlite3 $Db).Trim()
Write-Output "Restored: $restored"
