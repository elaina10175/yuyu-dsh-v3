"""Capture a quiescent four-database snapshot into a new private directory."""
from contextlib import ExitStack, closing
import hashlib
import json
from pathlib import Path
import shutil
import sqlite3
import sys


QUERIES = {
    'host.sqlite': {
        'outbox': 'SELECT status, count(*) FROM outbox GROUP BY status',
        'inbox': 'SELECT state, count(*) FROM inbox GROUP BY state',
    },
    'transport.sqlite': {
        'commands': 'SELECT state, count(*) FROM commands GROUP BY state',
        'inbound': 'SELECT acked, count(*) FROM inbound GROUP BY acked',
    },
    'memory.sqlite': {'facts': 'SELECT status, count(*) FROM facts GROUP BY status'},
    'revocations.sqlite': {'revocations': 'SELECT count(*) FROM revocations'},
}


def digest(path):
    with path.open('rb') as file:
        return hashlib.file_digest(file, 'sha256').hexdigest()


def open_readonly(path):
    return sqlite3.connect(path.resolve().as_uri() + '?mode=ro', uri=True, timeout=3)


def summarize(connection, name):
    return {label: connection.execute(sql).fetchall() for label, sql in QUERIES[name].items()}


def verify_pair(databases):
    identities = [databases[name].execute('SELECT version, journal_id FROM meta').fetchall()
                  for name in ('memory.sqlite', 'revocations.sqlite')]
    if identities[0] != identities[1] or len(identities[0]) != 1 or not identities[0][0][1]:
        raise RuntimeError('Memory and revocation journal do not match')


def capture(runtime, target):
    target.mkdir()
    with ExitStack() as stack:
        sources = {name: stack.enter_context(closing(open_readonly(runtime / name))) for name in QUERIES}
        versions = {name: db.execute('PRAGMA data_version').fetchone() for name, db in sources.items()}
        for source in sources.values():
            source.execute('BEGIN')
            source.execute('SELECT count(*) FROM sqlite_master').fetchone()
        verify_pair(sources)
        report = {}
        for name, source in sources.items():
            with closing(sqlite3.connect(target / name)) as destination:
                source.backup(destination)
                destination.execute('PRAGMA journal_mode=DELETE').fetchone()
                if destination.execute('PRAGMA integrity_check').fetchall() != [('ok',)]:
                    raise RuntimeError(f'Integrity check failed for {name}')
                counts = summarize(destination, name)
                if counts != summarize(source, name):
                    raise RuntimeError(f'Backup counts differ for {name}')
                report[name] = {'integrity': 'ok', 'counts': counts}
        for source in sources.values():
            source.rollback()
        if any(db.execute('PRAGMA data_version').fetchone() != versions[name]
               for name, db in sources.items()):
            raise RuntimeError('A runtime writer committed during capture. Keep this incomplete copy isolated and retry while paused.')
    drill = target.parent / 'restore-drill'
    drill.mkdir()
    with ExitStack() as stack:
        restored = {}
        for name in QUERIES:
            shutil.copyfile(target / name, drill / name)
            checksum = digest(target / name)
            if digest(drill / name) != checksum:
                raise RuntimeError(f'Restore bytes differ for {name}')
            db = stack.enter_context(closing(open_readonly(drill / name)))
            restored[name] = db
            if db.execute('PRAGMA integrity_check').fetchall() != [('ok',)] or summarize(db, name) != report[name]['counts']:
                raise RuntimeError(f'Restore verification failed for {name}')
            report[name]['sha256'] = checksum
        verify_pair(restored)
    for name in QUERIES:
        (drill / name).unlink()
    drill.rmdir()
    return {'databases': report, 'journalPairVerified': True, 'noCommitsObservedDuringCapture': True,
            'isolatedRestoreVerified': True}


if __name__ == '__main__':
    print(json.dumps(capture(Path(sys.argv[1]), Path(sys.argv[2])), indent=2))
