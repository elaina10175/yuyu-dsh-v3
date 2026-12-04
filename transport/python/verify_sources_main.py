"""Read-only, one-shot source verification for the desktop adapter."""
import json
from pathlib import Path
import sys

sys.path.insert(0, str(Path(__file__).resolve().parent))
from yuyu_transport.message_evidence import MessageEvidence
from yuyu_transport.wechat_snapshots import WeChatSnapshots


def main():
    result = {"status": "unavailable"}
    try:
        raw = sys.stdin.buffer.read(128 * 1024 + 1)
        if len(raw) > 128 * 1024:
            raise ValueError("source check too large")
        request = json.loads(raw)
        config, sources = request["config"], request["sources"]
        if not isinstance(sources, list) or not 1 <= len(sources) <= 80:
            raise ValueError("invalid source count")
        source = WeChatSnapshots(
            db_root=config["dbRoot"], account_directory=config["accountDirectory"],
            account_id=config["accountId"], generation=config["generation"],
            keys_file=config["keysFile"], workdir=request["workdir"], stable_read=True,
        )
        evidence = MessageEvidence(source, (proof["chatId"] for proof in sources))
        changed = evidence.memory_sources_current(sources)
        result = {"status": "changed", "sourceEventId": changed} if changed else {"status": "valid"}
    except Exception:
        # The caller only needs the outcome. Never emit raw database errors or paths.
        pass
    print(json.dumps(result))


if __name__ == "__main__":
    main()
