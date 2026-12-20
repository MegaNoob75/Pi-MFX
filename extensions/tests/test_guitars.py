"""Saved guitar isolation, legacy migration, restart and write-failure checks."""
import copy
import importlib.util
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec=importlib.util.spec_from_file_location("guitar_service",Path(__file__).resolve().parents[1]/"pigts/service.py")
service=importlib.util.module_from_spec(spec);spec.loader.exec_module(service)

def model(tuning,first):
    return {"schema":1,"tuning":tuning,"reference":440,"margin":.12,"chordThreshold":.12,"strings":[{"string":1,"midi":64,"features":[first,1-first,0,0,0,0,0,0]}],"chords":[]}

class GuitarSetups(unittest.TestCase):
    def setUp(self):
        self.temp=tempfile.TemporaryDirectory();root=Path(self.temp.name);self.data=root/"data";self.runtime=root/"run"
        self.s=service.Service(self.data,self.runtime,True);self.s.command("profile/create",{"name":"Player"})
    def tearDown(self):self.s.detector.close();self.temp.cleanup()
    def test_switch_restores_each_guitars_settings_and_training(self):
        s=self.s;p=s.store["profiles"][0];a=p["settings"]["activeGuitar"]
        s.command("guitar/rename",{"name":"Strat"});s.command("detection/config",{"gate":.008})
        a_model=model([40,45,50,55,59,64],.8);p["settings"]["instrument"]=a_model;p["settings"]["setup"]={"completed":True}
        s.command("guitar/create",{"name":"Les Paul"});b=p["settings"]["activeGuitar"]
        self.assertNotEqual(a,b);self.assertNotIn("instrument",p["settings"]);self.assertNotIn("setup",p["settings"])
        s.command("detection/config",{"gate":.002,"tuning":[38,45,50,55,59,64]})
        b_model=model([38,45,50,55,59,64],.3);p["settings"]["instrument"]=b_model
        s.command("guitar/select",{"id":a})
        self.assertEqual(p["settings"]["instrument"],a_model);self.assertEqual(s.detector.config["gate"],.008)
        self.assertTrue(p["settings"]["setup"]["completed"])
        s.command("guitar/select",{"id":b})
        self.assertEqual(p["settings"]["instrument"],b_model);self.assertEqual(s.detector.config["tuning"][0],38)
        self.assertEqual(s.detector.config["gate"],.002)
        self.assertNotIn("guitars",s.state()["profiles"][0]["settings"])
    def test_last_selected_guitar_and_latest_working_settings_survive_restart(self):
        self.s.command("guitar/create",{"name":"Acoustic"});ident=self.s.state()["activeGuitar"]
        self.s.command("detection/config",{"gate":.007})
        self.s.detector.close();self.s=service.Service(self.data,self.runtime,True)
        self.assertEqual(self.s.state()["activeGuitar"],ident);self.assertEqual(self.s.detector.config["gate"],.007)
        self.assertEqual([r["name"] for r in self.s.state()["guitarSetups"]],["Guitar 1","Acoustic"])

    def test_restart_enters_note_mode_and_uses_saved_lab_tuning(self):
        p=self.s.store["profiles"][0]
        p["settings"]["lab"]=service.music_module.settings({"courses":[[35],[40],[45],[50],[55],[59],[64]]})
        self.s.command("detection/config",{"mode":"chord"})
        self.s.detector.close();self.s=service.Service(self.data,self.runtime,True)
        self.assertEqual(self.s.detector.config["mode"],"pitch")
        self.assertEqual(self.s.detector.config["tuning"][0],35)
        self.assertLess(self.s.detector.config["minimum"],440*2**((35-69)/12))
    def test_failed_switch_rolls_back_both_records_and_live_config(self):
        a=self.s.state()["activeGuitar"];self.s.command("guitar/create",{"name":"Second"})
        self.s.command("detection/config",{"gate":.006});before=copy.deepcopy(self.s.store)
        with patch.object(service,"save_json",side_effect=OSError("disk full")):
            with self.assertRaises(OSError):self.s.command("guitar/select",{"id":a})
        self.assertEqual(self.s.store,before);self.assertEqual(self.s.detector.config["gate"],.006)
    def test_active_training_and_queued_old_guitar_writes_are_blocked(self):
        old=self.s.state()["activeGuitar"];self.s.command("guitar/create",{"name":"Second"})
        with self.assertRaisesRegex(ValueError,"guitar changed"):self.s.command("detection/config",{"gate":.01,"expectedGuitar":old})
        self.s.practice=SimpleNamespace(active=True)
        with self.assertRaisesRegex(ValueError,"Finish or cancel"):self.s.command("guitar/select",{"id":old})
        self.s.practice=None
    def test_legacy_examples_become_first_guitar_without_loss(self):
        settings={"detection":{"gate":.009},"instrument":model([40,45,50,55,59,64],.8),"setup":{"completed":True}}
        original=copy.deepcopy(settings);rows=service.guitars_module.ensure(settings)
        self.assertEqual(rows[0]["settings"],original);self.assertEqual(settings["instrument"],original["instrument"])
        ident=settings["activeGuitar"];service.guitars_module.ensure(settings);self.assertEqual(settings["activeGuitar"],ident)
    def test_invalid_backup_guitar_and_duplicate_names_are_rejected(self):
        with self.assertRaises(ValueError):self.s.command("guitar/create",{"name":"guitar 1"})
        settings={"guitars":[{"id":"x","name":"Guitar","settings":{"guitars":[]}}],"activeGuitar":"x"}
        with self.assertRaises(ValueError):service.guitars_module.validate(settings,lambda x:x,lambda x:x,lambda x:True)

if __name__=="__main__":unittest.main()
