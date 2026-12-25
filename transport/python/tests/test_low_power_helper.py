import unittest
from unittest.mock import patch

from yuyu_transport import low_power_helper as helper


class LowPowerHelperTests(unittest.TestCase):
    @patch.object(helper.sys, "platform", "win32")
    @patch.object(helper, "_win32_user32")
    @patch.object(helper, "_query_ccd")
    def test_probe_propagates_ccd_status(self, query, user32):
        user32.return_value.EnumDisplayDevicesW.return_value = False
        query.return_value = (5, [], [])
        failed = helper.probe_displays()
        self.assertFalse(failed["ok"])
        self.assertTrue(failed["supported"])
        self.assertEqual(failed["error"], "query-ccd-5")
        self.assertEqual(failed["virtualDisplay"]["error"], failed["error"])
        self.assertFalse(failed["virtualDisplay"].get("verified"))

        query.return_value = (0, [], [])
        result = helper.probe_displays()
        self.assertTrue(result["ok"])
        self.assertTrue(result["virtualDisplay"]["verified"])
        self.assertEqual(result["virtualDisplay"]["physicalActiveCount"], 0)

    @patch.object(helper.sys, "platform", "linux")
    def test_unsupported_topology_is_unverified(self):
        self.assertFalse(helper.probe_displays()["virtualDisplay"].get("verified"))

    def test_pick_frequency_exact_and_fallback(self):
        supported = [60, 100, 120, 144, 240, 275]
        self.assertEqual(
            helper._pick_frequency(supported, 60, fallback_lowest=True, prefer_highest=False),
            60,
        )
        self.assertEqual(
            helper._pick_frequency([48, 90, 120], 60, fallback_lowest=True, prefer_highest=False),
            90,
        )
        self.assertEqual(
            helper._pick_frequency(supported, 60, fallback_lowest=True, prefer_highest=True),
            275,
        )
        self.assertIsNone(
            helper._pick_frequency(supported, 75, fallback_lowest=False, prefer_highest=False),
        )
        self.assertIsNone(
            helper._pick_frequency([], 60, fallback_lowest=True, prefer_highest=False),
        )

    def test_vdd_target_detection_isolates_gameviewer(self):
        self.assertTrue(
            helper.is_vdd_target(
                "VDD by MTT",
                r"\\?\DISPLAY#MTT1337#1&15ecd195&0&UID256#{e6f07b5f-ee97-4a90-b076-33f57bf4eaa7}",
                r"\\?\ROOT#DISPLAY#0001#{5b45201d-f2f2-4f3b-85bb-30ff1f953599}",
            )
        )
        self.assertFalse(
            helper.is_vdd_target(
                "GameViewer Virtual Display",
                r"\\?\DISPLAY#GV0001#1&0&UID0#{e6f07b5f}",
                r"\\?\ROOT#DISPLAY#0000#{5b45201d}",
            )
        )
        self.assertTrue(
            helper.is_other_virtual_target(
                "GameViewer Virtual Display",
                r"\\?\DISPLAY#GV0001#1&0&UID0#{e6f07b5f}",
                r"\\?\ROOT#DISPLAY#0000#{5b45201d}",
            )
        )
        self.assertFalse(
            helper.is_other_virtual_target(
                "LECOO N2521SQ",
                r"\\?\DISPLAY#LEC2507#5&14d2c526&0&UID4353#{e6f07b5f}",
                r"\\?\PCI#VEN_10DE&DEV_2F18#E3CB39295C2DB04800#{5b45201d}",
            )
        )

    def test_detect_wake_key_triple_esc_and_combos(self):
        esc_times = []
        idle = {"ctrl": False, "alt": False, "esc": False, "space": False, "f12": False, "w": False}
        esc_down = {**idle, "esc": True}
        self.assertIsNone(helper._detect_wake_key(1.0, esc_down, idle, esc_times))
        self.assertIsNone(helper._detect_wake_key(1.1, esc_down, esc_down, esc_times))  # held key shouldn't double count
        self.assertIsNone(helper._detect_wake_key(1.5, esc_down, idle, esc_times))
        self.assertEqual(helper._detect_wake_key(2.1, esc_down, idle, esc_times), "Esc×3")
        # Ctrl+Alt+Space and Ctrl+Alt+W work even without RegisterHotKey
        combo = {**idle, "ctrl": True, "alt": True, "space": True}
        self.assertEqual(helper._detect_wake_key(3.0, combo, {**idle, "ctrl": True, "alt": True}, esc_times), "Ctrl+Alt+Space")
        combo_w = {**idle, "ctrl": True, "alt": True, "w": True}
        self.assertEqual(helper._detect_wake_key(4.0, combo_w, {**idle, "ctrl": True, "alt": True}, esc_times), "Ctrl+Alt+W")


if __name__ == "__main__":
    unittest.main()
