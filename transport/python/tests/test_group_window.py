"""分组窗口核对：canary 保持精确人数，常规群允许成员数变化。"""
import unittest

from yuyu_transport.windows_uia import UIBlocked, WindowsUI


class Node:
    def __init__(self, name, automation_id, offscreen=False):
        self.Name = name
        self.AutomationId = automation_id
        self.IsOffscreen = offscreen


class Engine:
    def __init__(self, chat, bubbles):
        self.chat, self.bubbles = chat, bubbles

    def current_chat(self):
        return self.chat

    def _message_list(self):
        return object()

    def _read_edit_value(self, edit):
        return ""


class GroupWindowTests(unittest.TestCase):
    def ui(self, chat, title, bubbles, member_count=None, regular=False):
        ui = WindowsUI.__new__(WindowsUI)
        nodes = [Node(title, "mmui::ChatTitleView.big_title_line_h_view")]
        nodes += [Node(text, "mmui::ChatBubbleItemView.chat_bubble_item_view") for text in bubbles]
        ui.nodes = lambda root=None: nodes
        ui.engine = Engine(chat, None)
        peer = {"displayName": "测试群", "anchorText": "@羽羽 今天天气怎么样"}
        if member_count is not None:
            peer["verifiedGroupMemberCount"] = member_count
        if regular:
            peer["groupMode"] = "regular"
        return ui, peer

    def test_canary_exact_member_count(self):
        ui, peer = self.ui("测试群", "测试群(7)", ["@羽羽 今天天气怎么样"], member_count=7)
        ui.verify_group_window(object(), peer)  # 不抛异常即通过

    def test_canary_member_count_mismatch(self):
        ui, peer = self.ui("测试群", "测试群(9)", ["@羽羽 今天天气怎么样"], member_count=7)
        with self.assertRaises(UIBlocked) as caught:
            ui.verify_group_window(object(), peer)
        self.assertEqual(str(caught.exception), "test group window could not be verified")

    def test_regular_allows_member_count_change(self):
        ui, peer = self.ui("测试群", "测试群(9)", ["@羽羽 今天天气怎么样"], member_count=7, regular=True)
        ui.verify_group_window(object(), peer)  # 不抛异常即通过

    def test_regular_duplicate_anchor_does_not_block(self):
        # 连续刷多条相同 @ 时 UI 无法确定是哪一条；常规群已由数据库
        # group_origin_current 核对来源，不应再被 UI 锚点歧义挡死。
        ui, peer = self.ui("测试群", "测试群(9)", ["@羽羽 今天天气怎么样"] * 3, regular=True)
        ui.verify_group_window(object(), peer)  # 不抛异常即通过

    def test_regular_missing_anchor_does_not_block(self):
        ui, peer = self.ui("测试群", "测试群(9)", ["别的话"], regular=True)
        ui.verify_group_window(object(), peer)  # 常规群允许 anchor 不在视口

    def test_missing_anchor_stays_explicit(self):
        ui, peer = self.ui("测试群", "测试群(7)", ["别的话"], member_count=7)
        with self.assertRaises(UIBlocked) as caught:
            ui.verify_group_window(object(), peer)
        self.assertEqual(str(caught.exception), "test group chat anchor unavailable")

    def test_wrong_chat_rejected(self):
        ui, peer = self.ui("另一个群", "测试群(7)", ["@羽羽 今天天气怎么样"], member_count=7)
        with self.assertRaises(UIBlocked):
            ui.verify_group_window(object(), peer)

    def test_zero_focus_chat_only_fills_missing_engine_chat(self):
        ui, peer = self.ui(None, "测试群(7)", [], regular=True)
        ui.verify_group_window(object(), peer, current_chat="测试群")
        with self.assertRaises(UIBlocked):
            ui.verify_group_window(object(), peer)
        ui.engine.chat = "另一个群"
        with self.assertRaises(UIBlocked):
            ui.verify_group_window(object(), peer, current_chat="测试群")


if __name__ == "__main__":
    unittest.main()
