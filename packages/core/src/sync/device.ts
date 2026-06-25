import type { Database } from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { hostname } from 'node:os'

// Per-device identity, persisted in the local (non-CRR) kv table so it never
// replicates. The id is stable for the life of the profile; the name is
// user-facing and defaults to the machine hostname.

export function getDeviceId(db: Database): string {
  const existing = db.prepare("SELECT value FROM kv WHERE key = 'sync:device_id'").pluck().get()
  if (existing) return String(existing)
  const id = randomUUID()
  db.prepare("INSERT INTO kv(key, value) VALUES ('sync:device_id', ?)").run(id)
  return id
}

export function getDeviceName(db: Database): string {
  const existing = db.prepare("SELECT value FROM kv WHERE key = 'sync:device_name'").pluck().get()
  if (existing) return String(existing)
  let name = 'this device'
  try {
    name = hostname() || name
  } catch {
    /* hostname unavailable */
  }
  db.prepare("INSERT INTO kv(key, value) VALUES ('sync:device_name', ?)").run(name)
  return name
}

export function setDeviceName(db: Database, name: string): void {
  db.prepare(
    "INSERT INTO kv(key, value) VALUES ('sync:device_name', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value",
  ).run(name)
}
