#!/usr/bin/env python3
"""Maintainer-run Phase 7 checks. Authored on Windows; execute on the Pi."""
import base64
import importlib.util
import json
from pathlib import Path
import struct
import tempfile
import unittest

ROOT=Path(__file__).resolve().parents[1]/"pigts"
def module(name):
    spec=importlib.util.spec_from_file_location("phase7_"+name,ROOT/(name+".py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m
score=module("score_import");repertoire=module("repertoire")

def smf(events,division=480,fmt=0):
    data=events+b"\x00\xff\x2f\x00"
    return b"MThd"+struct.pack(">IHHH",6,fmt,1,division)+b"MTrk"+struct.pack(">I",len(data))+data

class MidiTests(unittest.TestCase):
    def test_ppq_running_status_and_velocity_zero_off(self):
        result=score.midi(smf(b"\x00\x90\x3c\x64\x83\x60\x3c\x00"))
        event=result["tracks"][0]["events"][0]
        self.assertEqual(event["notes"][0]["midi"],60);self.assertEqual(event["duration"],1)
    def test_chord_groups_and_sustain(self):
        raw=b"\x00\x90\x3c\x64\x00\x90\x40\x64\x00\xb0\x40\x7f\x83\x60\x80\x3c\x00\x00\x80\x40\x00\x83\x60\xb0\x40\x00"
        event=score.midi(smf(raw))["tracks"][0]["events"][0]
        self.assertEqual(len(event["notes"]),2);self.assertEqual(event["duration"],2)
    def test_source_tempo_meter_and_channel_separation(self):
        raw=b"\x00\xff\x51\x03\x07\xa1\x20\x00\xff\x58\x04\x07\x03\x18\x08\x00\x90\x3c\x64\x00\x91\x40\x64\x83\x60\x80\x3c\x00\x00\x81\x40\x00"
        result=score.midi(smf(raw));self.assertEqual(len(result["tracks"]),2);self.assertEqual(result["tempos"][0]["bpm"],120);self.assertEqual(result["bars"][0]["duration"],3.5)
    def test_rejects_format_two_smpte_and_corrupt_payloads(self):
        for raw in [smf(b"",fmt=2),smf(b"",division=0xe728),smf(b"\x00\x3c\x64"),smf(b"\x00\x90\x3c"),b"MThd"]:
            with self.subTest(raw=raw),self.assertRaises(ValueError):score.midi(raw)
    def test_malformed_canonical_nested_data_is_rejected(self):
        for value in [{"schema":"pigts-score-v1","tracks":[None]}, {"schema":"pigts-score-v1","tracks":[{}],"tempos":None}]:
            with self.assertRaises(ValueError):score.canonical(value)

class PassageTests(unittest.TestCase):
    def setUp(self):self.score=score.canonical(repertoire.original());self.config=repertoire.music.settings({})
    def plan(self,**patch):return repertoire.plan(self.score,"a"*24,self.config,repertoire.settings({"track":"guitar",**patch}))
    def test_methods_preserve_fingerings_and_ordered_timing(self):
        for strategy in repertoire.STRATEGIES:
            lesson=self.plan(strategy=strategy,mode="timed" if strategy=="rhythmFirst" else "wait")
            self.assertLessEqual(len(lesson["steps"]),512)
            self.assertEqual([s["quarter"] for s in lesson["steps"]],sorted(s["quarter"] for s in lesson["steps"]))
            for s in lesson["steps"]:
                for p in s["positions"]:self.assertIn(p["midi"],[n+lesson["settings"]["capo"]+p["fret"] for n in lesson["settings"]["courses"][p["string"]]])
    def test_tempo_map_warps_seconds_without_losing_bar_identity(self):
        self.score["tempos"]=[{"quarter":0,"bpm":120},{"quarter":4,"bpm":60}]
        lesson=self.plan(mode="timed",tempo="source",speed=50)
        target=next(s for s in lesson["steps"] if s["bar"]==3)
        self.assertEqual(target["quarter"],12);self.assertEqual(lesson["rhythm"]["bpm"],60)
    def test_long_or_fast_arrangements_explain_limits(self):
        with self.assertRaises(ValueError):self.plan(loops=16,strategy="assemble")
        with self.assertRaises(ValueError):self.plan(mode="timed",poly="strum")
    def test_timed_confirmation_requires_exact_octave(self):
        lesson=self.plan(mode="timed",poly="melody");s=repertoire.Timed(lesson,"p",False,{"reference":440})
        target=lesson["steps"][0]
        self.assertTrue(s.confirms_pitch({"valid":True,"noteActive":True,"midiFloat":target["midi"]},target))
        self.assertFalse(s.confirms_pitch({"valid":True,"noteActive":True,"midiFloat":target["midi"]+12},target))

    def test_wait_song_chord_uses_target_tones_without_needing_a_name(self):
        note=self.score["tracks"][0]["events"][0]["notes"][0]
        self.score["tracks"][0]["events"][0]["notes"]=[{**note,"midi":n} for n in (48,52,55,57)]
        lesson=self.plan(poly="strum",mode="wait",tuningConfirmed=True)
        session=repertoire.Wait(lesson,"p",False,{"reference":440})
        target=session.target();self.assertEqual(target["targetKind"],"chord")
        pcs=sorted({n%12 for n in target["chordNotes"]})
        for frame in range(0,30000,480):
            reading={"rms":.1,"valid":False,"clipped":False,"events":[{"kind":"attack","frame":0,"id":1}] if frame==0 else [],
                     "chord":{"frame":frame+480,"windowMs":360,"chroma":[1/len(pcs) if pc in pcs else 0 for pc in range(12)],
                              "identification":{"resolved":True,"tonesStable":True,"pitchClasses":pcs,"status":"ambiguous"}}}
            session.feed(reading,frame,480,48000,frame,80,False,.0025)
        self.assertEqual(session.correct,1)
        self.assertEqual(session.wrong,0)
    def test_import_chunks_retry_and_player_scope(self):
        with tempfile.TemporaryDirectory() as folder:
            root=Path(folder);library=score.Library(root,root);raw=json.dumps(self.score).encode();u=library.begin({"kind":"gp","size":len(raw),"name":"mine.gp"},"a")
            chunk={"id":u["id"],"offset":0,"data":base64.b64encode(raw).decode()}
            library.chunk(chunk,"a");library.chunk(chunk,"a")
            with self.assertRaises(ValueError):library.finish({"id":u["id"]},"b")
            r=library.finish({"id":u["id"]},"a");self.assertEqual(r,library.finish({"id":u["id"]},"a"));self.assertEqual(len(library.listing()),1)
            with self.assertRaises(ValueError):library.get("../profiles")
    def test_simulation_and_retries_do_not_double_count(self):
        lesson=self.plan();s=repertoire.Wait(lesson,"p",False,{"reference":440});s.correct=1;s.finish(False,"stop");progress={}
        repertoire.record(progress,s.result);repertoire.record(progress,s.result);self.assertEqual(progress["repertoireTotals"]["sessions"],1)
        other={};repertoire.record(other,{**s.result,"simulated":True});self.assertEqual(other,{})

if __name__=="__main__":unittest.main()
