export function migrateCoreJournal(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS core_policy_changes (
      revision INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT NOT NULL, actor TEXT NOT NULL,
      reason TEXT NOT NULL, occurred_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS core_channel_accounts (
      channel TEXT NOT NULL, account_id TEXT NOT NULL, epoch TEXT NOT NULL, subject_id TEXT NOT NULL,
      PRIMARY KEY(channel, account_id)
    );
    CREATE TABLE IF NOT EXISTS core_principals (id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS core_identity_links (
      channel TEXT NOT NULL, account_id TEXT NOT NULL, subject_id TEXT NOT NULL,
      principal_id TEXT NOT NULL REFERENCES core_principals(id), active INTEGER NOT NULL,
      revision INTEGER NOT NULL REFERENCES core_policy_changes(revision),
      PRIMARY KEY(channel, account_id, subject_id)
    );
    CREATE TABLE IF NOT EXISTS core_audiences (
      memory_id TEXT PRIMARY KEY, fingerprint TEXT NOT NULL, kind TEXT NOT NULL,
      audience_ids TEXT NOT NULL, revision INTEGER NOT NULL REFERENCES core_policy_changes(revision)
    );
    CREATE TABLE IF NOT EXISTS core_revoked_sources (event_id TEXT PRIMARY KEY);
    CREATE TABLE IF NOT EXISTS core_policy_state (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TRIGGER IF NOT EXISTS core_memory_revoked AFTER INSERT ON revocations
    BEGIN
      INSERT INTO core_policy_changes(kind,actor,reason,occurred_at)
        VALUES ('memory.revoked','core',NEW.reason,NEW.at);
    END;
    INSERT OR IGNORE INTO core_principals VALUES ('person:owner');
  `);
}
