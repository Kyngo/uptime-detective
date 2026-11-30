/** SQLite timestamps and older API values without an offset are UTC. */
export function parseTimestamp(value: string): number {
  const iso = value.trim().replace(' ', 'T');
  const normalized = /T.*(?:Z|[+-]\d{2}:?\d{2})$/i.test(iso) || !iso.includes('T') ? iso : iso + 'Z';
  return Date.parse(normalized);
}

export function sqliteTimestamp(timestamp: number): string {
  return new Date(timestamp).toISOString().slice(0, 19).replace('T', ' ');
}
