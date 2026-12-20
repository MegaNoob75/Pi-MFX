"""Maintainer-run learning recipes, bounds and adaptive suggestions; no devices."""
import importlib.util
from pathlib import Path
import unittest

ROOT=Path(__file__).resolve().parents[1]/"pigts"
def component(name):
    spec=importlib.util.spec_from_file_location("learning_test_"+name,ROOT/(name+".py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m

learning=component("learning");music=component("music");harmony=component("harmony");rhythm=component("rhythm")


class Learning(unittest.TestCase):
    def test_recent_recovery_retires_lifetime_trouble(self):
        progress={"practiceTotals":{"byNote":{"60":{"correct":1,"wrong":8,"missed":0}}},"practiceSessions":[{"byNote":{"60":{"correct":5,"wrong":0,"missed":0}}}]}
        self.assertEqual(learning.trouble(progress,{},[{"pitches":[60]}]),[])
        progress["practiceSessions"]=[]
        self.assertEqual(learning.trouble(progress,{},[{"pitches":[60]}])[0]["midi"],60)

    def test_guided_return_points_are_bounded_and_validated(self):
        key="a"*20
        self.assertEqual(learning.preferences({"guided":{key:{"stage":"recall","section":2}}})["guided"][key]["section"],2)
        for value in ({"bad":{"stage":"chunk","section":0}},{key:{"stage":"fake","section":0}},{key:{"stage":"chunk","section":True}},{key:{"stage":"chunk","section":64}}):
            with self.assertRaises(ValueError):learning.preferences({"guided":value})

    def test_guided_connection_uses_shared_landmarks(self):
        config=music.settings({"family":"scale","scale":"majorPentatonic"})
        shapes=music.scale_positions(config)
        self.assertGreater(len(shapes),1)
        first,second=shapes[:2]
        config=music.settings({"scalePosition":first["id"],"connectPosition":True,"fromFret":min(first["fromFret"],second["fromFret"]),"toFret":max(first["toFret"],second["toFret"])},config)
        lesson=learning.guided_plan(config,"connect",0,music)
        common={(c["string"],c["fret"]) for c in first["cells"]}&{(c["string"],c["fret"]) for c in second["cells"]}
        target=lesson["steps"][0]["position"]
        self.assertIn((target["string"],target["fret"]),common)
        self.assertEqual(lesson["steps"][0]["position"],lesson["steps"][2]["position"])
        self.assertNotEqual(lesson["steps"][0]["position"],lesson["steps"][1]["position"])
        self.assertEqual(lesson["guided"]["key"],learning.guided_key(config))
        self.assertEqual(learning.guided_key({**config,"labels":"degrees"}),learning.guided_key(config))
        self.assertNotEqual(learning.guided_key({**config,"root":1}),learning.guided_key(config))

    def test_guided_sections_preserve_notes_and_bounds(self):
        config=music.settings({"family":"scale","scale":"majorPentatonic","mode":"wait"})
        route=learning.guided_plan(config,"route",0,music)
        chunks=[]
        for index in range((len(route["steps"])+3)//4):
            chunk=learning.guided_plan(config,"chunk",index,music)
            self.assertEqual([s["index"] for s in chunk["steps"]],list(range(len(chunk["steps"]))))
            chunks.extend(s["midi"] for s in chunk["steps"])
        self.assertEqual(chunks,[s["midi"] for s in route["steps"]])
        self.assertEqual(learning.guided_plan(config,"recall",0,music)["settings"]["family"],"recall")
        for stage,section in (("bad",0),("chunk",-1),("chunk",True),("chunk",9999),("connect",0)):
            with self.assertRaises(ValueError):learning.guided_plan(config,stage,section,music)

    def test_original_recipe_settings_are_valid(self):
        for path in learning.PATHS.values():
            for step in path["steps"]:
                config=music.settings(step.get("lab",{}))
                if "threeNpsPosition" in step:
                    shapes=music.scale_positions(config);index=next(i for i,p in enumerate(shapes) if p["number"]==step["threeNpsPosition"]);shape=shapes[index]
                    end=shapes[index+1]["toFret"] if config["connectPosition"] else shape["toFret"]
                    config=music.settings({"scalePosition":shape["id"],"fromFret":shape["fromFret"],"toFret":max(shape["toFret"],end)},config)
                if "lab" in step:music.plan(config)
                if "harmony" in step:harmony.plan(config,harmony.settings(step["harmony"]))
                if "rhythm" in step:rhythm.plan(config,rhythm.settings(step["rhythm"]))

    def test_three_nps_visits_three_positions_per_string(self):
        base=music.settings({"family":"threeNps","scale":"major","direction":"up"})
        shape=music.scale_positions(base)[0]
        config=music.settings({"scalePosition":shape["id"],"fromFret":shape["fromFret"],"toFret":shape["toFret"]},base)
        steps=music.plan(config)["steps"]
        self.assertEqual(len(steps),18)
        for string in range(6):
            group=steps[string*3:string*3+3]
            self.assertEqual([s["position"]["string"] for s in group],[string]*3)
            self.assertEqual(len({s["position"]["fret"] for s in group}),3)
        down=music.plan(music.settings({"direction":"down"},config))["steps"]
        self.assertEqual([s["position"] for s in down],list(reversed([s["position"] for s in steps])))
        for patch in ({"scale":"majorPentatonic","scalePosition":""},{"connectPosition":True}):
            with self.assertRaises(ValueError):music.plan(music.settings(patch,config))

    def test_overlay_default_and_bounds(self):
        self.assertEqual(learning.appearance({})["overlayOpacity"],32)
        for value in (True,9,66,"32"):
            with self.assertRaises(ValueError):learning.appearance({"overlayOpacity":value})
        self.assertEqual(learning.appearance({"overlayOpacity":50},{"theme":"My theme"})["theme"],"My theme")

    def test_note_palette_fret_size_and_sound_validation(self):
        defaults=learning.appearance({});self.assertEqual(defaults["fretNumberSize"],18);self.assertEqual(defaults["previewInstrument"],"acoustic")
        self.assertEqual(learning.appearance({"rootNoteColor":"#123ABC"})["rootNoteColor"],"#123ABC")
        for patch in ({"scaleNoteColor":"red"},{"otherNoteColor":"url(example)"},{"fretNumberSize":29},{"previewVolume":101},{"previewSustainMs":0},{"previewInstrument":"unknown"}):
            with self.assertRaises(ValueError):learning.appearance(patch)

    def test_unrecognised_reviewed_steps_are_rejected(self):
        with self.assertRaises(ValueError):learning.preferences({"done":["fake:step"]})
        self.assertEqual(learning.preferences({"done":["pentatonic:connect"]})["done"],["pentatonic:connect"])

    def test_trouble_notes_need_repeated_playable_errors(self):
        config=music.settings({});positions=music.positions(config)
        progress={"practiceTotals":{"byNote":{"60":{"correct":1,"wrong":2,"missed":1},"61":{"correct":1,"wrong":1,"missed":0},"0":{"correct":0,"wrong":9,"missed":0}}}}
        self.assertEqual([r["midi"] for r in learning.trouble(progress,config,positions)],[60])


if __name__=="__main__":unittest.main()
