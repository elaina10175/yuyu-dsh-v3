"""Normalize the display names used by WeChat's chat selector."""
import re

_NUMBER_SUFFIX = re.compile(r"^(.*?)\s*[（(]\s*\d+\s*[）)]\s*$")


def norm_chat_name(text):
    head = str(text or "").split("\n", 1)[0].strip()
    for tail in ("长按鼠标", "语音输入", "按住说话", "按 Enter", "按回车"):
        if tail in head:
            head = head.split(tail, 1)[0].strip()
    while (match := _NUMBER_SUFFIX.match(head)) and match.group(1).strip():
        head = match.group(1).strip()
    return head
