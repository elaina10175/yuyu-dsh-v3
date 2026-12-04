"""运行期可扩充的聊天白名单。

dev.63 起「允许采集的聊天」不再等于启动配置：自动发现上报的新聊天要能立刻生效，
否则新聊天要等重启才会被采集，和「每次有新聊天就建一个对应会话」矛盾。

capture / message_evidence / database_reader / bridge_loop 共用同一个实例，
保证四处看到的是同一份白名单（以前各自 frozenset 化，天然会分叉）。
"""
import threading


class ChatSet:
    def __init__(self, chat_ids=()):
        self._lock = threading.Lock()
        self._ids = set()
        for chat_id in chat_ids:
            self.add(chat_id)

    def add(self, chat_id):
        chat_id = str(chat_id or "").strip()
        if not chat_id:
            raise ValueError("chatId required")
        with self._lock:
            fresh = chat_id not in self._ids
            self._ids.add(chat_id)
        return fresh

    def __contains__(self, chat_id):
        with self._lock:
            return chat_id in self._ids

    def __iter__(self):
        with self._lock:
            return iter(tuple(self._ids))

    def __len__(self):
        with self._lock:
            return len(self._ids)

    def snapshot(self):
        with self._lock:
            return tuple(self._ids)
