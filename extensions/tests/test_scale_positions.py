"""Maintainer-run scale-position and appearance regressions. Run on the Pi."""
import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("position_music",Path(__file__).resolve().parents[1]/"pigts/music.py")
music=importlib.util.module_from_spec(spec);spec.loader.exec_module(music)


class Positions(unittest.TestCase):
    def test_pentatonic_positions_repeat_and_stay_in_scale(self):
        for scale in ("majorPentatonic","minorPentatonic"):
            config=music.settings({"scale":scale,"root":0})
            positions=music.scale_positions(config)
            self.assertEqual({p["number"] for p in positions if int(p["id"])<12},set(range(1,6)))
            for position in positions:
                self.assertEqual(len(position["cells"]),12)
                for cell in position["cells"]:
                    self.assertIn((config["courses"][cell["string"]][0]+cell["fret"]-config["root"])%12,music.intervals(config))

    def test_scale_run_uses_only_the_selected_shape(self):
        config=music.settings({"scale":"majorPentatonic","family":"scale","root":0})
        position=next(p for p in music.scale_positions(config) if p["number"]==1)
        config=music.settings({"scalePosition":position["id"],"fromFret":position["fromFret"],"toFret":position["toFret"]},config)
        lesson=music.plan(config);allowed={(c["string"],c["fret"]) for c in position["cells"]}
        self.assertTrue(lesson["steps"])
        self.assertTrue(all((s["position"]["string"],s["position"]["fret"]) in allowed for s in lesson["steps"]))

    def test_tuning_and_root_changes_clear_old_position(self):
        before=music.settings({"scalePosition":"8","scale":"majorPentatonic"})
        for patch in ({"root":2},{"capo":2},{"scale":"minorPentatonic"}):
            self.assertEqual(music.settings(patch,before)["scalePosition"],"")

    def test_other_scales_do_not_invent_five_positions(self):
        self.assertEqual(music.scale_positions(music.settings({"scale":"blues"})),[])


if __name__=="__main__":unittest.main()
