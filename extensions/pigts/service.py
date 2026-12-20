#!/usr/bin/env python3
"""Independent Pi-GTS detection/calibration service. No audio device is opened."""
import argparse
import importlib.util
import hashlib
import json
import math
import os
from pathlib import Path
import re
import selectors
import signal
import socket
import struct
import sys
import time
import uuid

def load_component(name):
    specification = importlib.util.spec_from_file_location("pigts_" + name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(specification)
    specification.loader.exec_module(module)
    return module


detection_module = load_component("detector")
checks_module = load_component("checks")
setup_module = load_component("setup")
music_module = load_component("music")
practice_module = load_component("practice")
harmony_module = load_component("harmony")
rhythm_module = load_component("rhythm")
arcade_module = load_component("arcade")
score_module = load_component("score_import")
repertoire_module = load_component("repertoire")
listening_module = load_component("listening")
coach_module = load_component("coach")
backup_module = load_component("backup")
learning_module = load_component("learning")
studies_module = load_component("studies")
instrument_module = load_component("instrument")
guitars_module = load_component("guitars")
HEADER_V1 = struct.Struct("<IIQqIId")
HEADER = struct.Struct("<IIQqIIdQII")
LIMIT = 1024 * 1024


def save_json(path, value):
    temporary = path.with_suffix(".pending")
    with temporary.open("w", encoding="utf-8") as stream:
        json.dump(value, stream, allow_nan=False, separators=(",", ":"))
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, path)


def validate_pack(pack):
    if not isinstance(pack, dict) or pack.get("schema") != 1:
        raise ValueError("exercise packs must use schema 1")
    if not re.fullmatch(r"[a-z][a-z0-9-]{0,63}", str(pack.get("id", ""))):
        raise ValueError("invalid exercise pack id")
    exercises = pack.get("exercises")
    if not isinstance(exercises, list) or len(exercises) > 256:
        raise ValueError("exercise pack must contain at most 256 exercises")
    seen = set()
    for exercise in exercises:
        for key in ("id", "title", "skill", "instructions", "difficulty"):
            if not isinstance(exercise.get(key), str) or not exercise[key].strip():
                raise ValueError("each exercise needs " + key)
        if exercise["id"] in seen:
            raise ValueError("exercise ids must be unique")
        seen.add(exercise["id"])
        if exercise["difficulty"] not in ("beginner", "intermediate", "advanced"):
            raise ValueError("invalid exercise difficulty")
        if not isinstance(exercise.get("events"), list) or len(exercise["events"]) > 4096:
            raise ValueError("exercise events must be a bounded list")
        last = -1
        for event in exercise["events"]:
            beat = event.get("beat")
            duration = event.get("duration")
            notes = event.get("notes")
            if not isinstance(beat, (int, float)) or not math.isfinite(beat) or beat < 0 or beat < last:
                raise ValueError("events must have ordered, nonnegative beats")
            if not isinstance(duration, (int, float)) or not math.isfinite(duration) or duration <= 0:
                raise ValueError("events need a positive duration")
            if not isinstance(notes, list) or len(notes) > 12 or any(type(n) is not int or not 0 <= n <= 127 for n in notes):
                raise ValueError("notes must be MIDI pitches; an empty list represents a rest")
            last = beat
        if not isinstance(exercise.get("scoring"), dict) or not isinstance(exercise.get("games"), list):
            raise ValueError("exercise needs scoring settings and game variants")
    return pack


class Service:
    def __init__(self, data, runtime, simulated=False):
        self.data, self.runtime = data, runtime
        self.data.mkdir(parents=True, exist_ok=True)
        self.runtime.mkdir(parents=True, exist_ok=True)
        self.profile_file = data / "profiles.json"
        self.appearance_file=data/"appearance.json"
        self.appearance=learning_module.appearance({})
        if self.appearance_file.exists():
            try:
                saved=json.loads(self.appearance_file.read_text(encoding="utf-8"))
                self.appearance=learning_module.appearance(saved)
            except (OSError,ValueError):pass
        self.store = {"schema": 1, "active": "", "profiles": []}
        if self.profile_file.exists():
            self.store = json.loads(self.profile_file.read_text(encoding="utf-8"))
            if self.store.get("schema") != 1:
                raise ValueError("unsupported profile schema; data has not been changed")
        for profile in self.store["profiles"]:guitars_module.ensure(profile["settings"])
        self.detector = detection_module.Detector(required=not simulated)
        self.instrument_calibration=None
        self.instrument_original=None
        self.instrument_notice=""
        self.string_tracker=instrument_module.StringTracker()
        self.display_hold=instrument_module.DisplayHold()
        self.display_context=None
        self.instrument_model_key=None
        self.instrument_model=None
        self.checks = checks_module.Checks()
        self.detector.configure(detection_module.configuration(self.active_settings()))
        self.peer = None
        self.pending_events = []
        self.stream_sequence = 0
        self.boot_id = uuid.uuid4().hex
        self.snapshot_sequence = 0
        self.check_save_error = ""
        self.check_save_retry = 0
        self.last_stream = 0
        self.saved_result = None
        self.setup = None
        self.setup_notice = ""
        self.setup_version = 0
        self.practice = None
        self.practice_saved = None
        self.practice_restored = False
        self.practice_error = ""
        self.practice_save_retry = 0
        self.preview_lab = music_module.settings({})
        self.preview_arcade = arcade_module.settings({})
        self.preview_harmony = harmony_module.settings({})
        self.preview_rhythm = rhythm_module.settings({})
        self.preview_repertoire = repertoire_module.settings({})
        self.preview_listening = listening_module.settings({})
        self.backup = backup_module.Transfer(runtime)
        self.repertoire = score_module.Library(data,runtime)
        self.original_piece = self.repertoire.add(repertoire_module.original())["id"]
        self.sim_frame = 0
        self.sim_next = time.monotonic()
        self.simulation = {"midi": 40, "cents": 0, "bpm": 120, "pattern": "repeated"}
        self.last_noise_result = None
        self.input_stale = False
        self.started = time.monotonic()
        self.simulated = simulated
        self.last_audio = 0
        self.blocks, self.gaps, self.stale = 0, 0, 0
        self.expected_frame = None
        self.last_transport_end = None
        self.last_playing = False
        self.rate, self.frame, self.timeline, self.bpm = 0, 0, 0, 120
        self.peak, self.rms = 0.0, 0.0
        self.wave = []
        self.pack_summary = None
        self.socket = None
        if not simulated:
            self.socket = socket.socket(socket.AF_UNIX, socket.SOCK_DGRAM)
            self.socket.setsockopt(socket.SOL_SOCKET, socket.SO_RCVBUF, 32 * 1024)
            self.socket.bind(str(runtime / "audio.sock"))
            self.socket.setblocking(False)

    def active_settings(self):
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        saved=profile.get("settings", {}).get("detection", {}) if profile else {}
        config=detection_module.configuration({**saved,"mode":"pitch","expectedChord":[]})
        if profile and "lab" in profile["settings"]:
            lab=music_module.settings(profile["settings"]["lab"])
            tuning=[course[0]+lab["capo"] for course in lab["courses"]]
            config["tuning"]=tuning
            config["minimum"]=max(20,min(config["minimum"],config["reference"]*2**((min(tuning)-69)/12)*.85))
        return config

    def guitar_command(self,command,payload):
        if self.setup or self.instrument_calibration or self.checks.active or self.checks.noise or self.practice and self.practice.active:raise ValueError("Finish or cancel training/setup before switching guitars")
        if self.practice:self.settle_practice()
        if self.practice_error or self.check_save_error:raise ValueError(self.practice_error or self.check_save_error)
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        if not profile:raise ValueError("Create or select a player first")
        before=json.loads(json.dumps(profile["settings"]))
        switching=command=="guitar/create" or command=="guitar/select" and payload.get("id")!=profile["settings"].get("activeGuitar")
        try:
            settings=profile["settings"]
            if command=="guitar/create":guitars_module.create(settings,payload.get("name"))
            elif command=="guitar/select":guitars_module.select(settings,payload.get("id"))
            elif command=="guitar/rename":guitars_module.rename(settings,payload.get("name"))
            else:raise ValueError("Unknown guitar setup command")
            config=self.active_settings() if switching else dict(self.detector.config)
            if switching:settings["detection"]=config
            save_json(self.profile_file,self.store)
        except Exception:profile["settings"]=before;raise
        if switching:
            self.detector.configure(config);self.string_tracker.reset();self.instrument_model_key=None;self.practice=None
            self.checks.result=None;self.checks.noise_result=None;self.pending_events.clear()
            self.setup_notice="Guitar setup loaded. Check tuning and use the same pickup and input gain as training."
        return self.state()

    def guitar_model(self):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        model=profile["settings"].get("instrument") if profile and profile["settings"].get("instrumentEnabled",True) else None
        key=(self.store["active"],id(model),tuple(self.detector.config["tuning"]),self.detector.config["reference"])
        if key!=self.instrument_model_key:
            self.instrument_model_key=key;self.string_tracker.reset()
            self.instrument_model=model if instrument_module.valid(model) and instrument_module.compatible(model,self.detector.config["tuning"],self.detector.config["reference"]) else None
        return self.instrument_model

    def cancel_instrument(self,notice="Calibration cancelled; saved examples were kept."):
        if self.instrument_original is not None:self.detector.configure(self.instrument_original)
        self.instrument_calibration=None;self.instrument_original=None;self.instrument_notice=notice
        self.string_tracker.reset()

    def instrument_command(self,command,payload):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        if command=="instrument/enable":
            if not profile or type(payload.get("enabled")) is not bool:raise ValueError("Select a player and choose enabled or disabled")
            if self.instrument_calibration or self.setup or self.practice and self.practice.active or self.checks.active or self.checks.noise:raise ValueError("Finish training or setup before changing calibration")
            previous=profile["settings"].get("instrumentEnabled",True);profile["settings"]["instrumentEnabled"]=payload["enabled"]
            try:save_json(self.profile_file,self.store)
            except Exception:profile["settings"]["instrumentEnabled"]=previous;raise
            self.string_tracker.reset()
            return self.state()
        if command=="instrument/start":
            if self.practice_error or self.check_save_error:raise ValueError(self.practice_error or self.check_save_error)
            if not profile:raise ValueError("Create or select a player first")
            if self.setup or self.checks.active or self.checks.noise or self.practice and self.practice.active:raise ValueError("Finish training or setup first")
            if self.instrument_calibration:raise ValueError("Finish or cancel the current calibration first")
            if self.simulated or not self.detector.context:raise ValueError("Guitar calibration needs live input and the ABI 4 detector on the Pi")
            mode=payload.get("mode","both")
            if mode not in ("strings","chords","both"):raise ValueError("Choose strings, chords or both")
            training=payload.get("training","add")
            if training not in ("add","replace"):raise ValueError("Choose add training or replace guitar examples")
            previous=profile["settings"].get("instrument") if training=="add" else None
            if not instrument_module.valid(previous):previous=None
            config=self.lab_config();tuning=[c[0]+config["capo"] for c in config["courses"]]
            if any(len(c)!=1 for c in config["courses"]):raise ValueError("String calibration currently needs one string per course; use chord practice for paired courses")
            if previous and not instrument_module.compatible(previous,tuning,self.detector.config["reference"]):previous=None
            chord_round=previous.get("chordRounds",1 if previous["chords"] else 0) if previous else 0
            targets=[]
            if mode in ("chords","both"):
                if [c[0] for c in config["courses"]]==[40,45,50,55,59,64]:
                    shape_sets=[
                        [("C",0,"",[None,3,2,0,1,0]),("Am",9,"m",[None,0,2,2,1,0]),("G",7,"",[3,2,0,0,0,3]),("D",2,"",[None,None,0,2,3,2])],
                        [("E",4,"",[0,2,2,1,0,0]),("Em",4,"m",[0,2,2,0,0,0]),("A",9,"",[None,0,2,2,2,0]),("Dm",2,"m",[None,None,0,2,3,1])],
                        [("A7",9,"7",[None,0,2,0,2,0]),("D7",2,"7",[None,None,0,2,1,2]),("E7",4,"7",[0,2,0,1,0,0]),("G7",7,"7",[3,2,0,0,0,1])],
                        [("Cmaj7",0,"maj7",[None,3,2,0,0,0]),("Am7",9,"m7",[None,0,2,0,1,0]),("Dsus2",2,"sus2",[None,None,0,2,3,0]),("Asus2",9,"sus2",[None,0,2,2,0,0])]]
                    shapes=shape_sets[chord_round%len(shape_sets)]
                    for shape,root,quality,frets in shapes:
                        targets.append({"name":music_module.NAMES[(root+config["capo"])%12]+quality+(f" · {shape} shape above capo" if config["capo"] else ""),
                                        "notes":[tuning[i]+f for i,f in enumerate(frets) if f is not None],
                                        "positions":[{"string":len(tuning)-i,"fret":f} for i,f in enumerate(frets) if f is not None]})
                else:
                    calibration_config=music_module.settings({"strings":[],"fromFret":0,"toFret":min(12,config["frets"]-config["capo"])},config)
                    lesson=harmony_module.plan(calibration_config,harmony_module.settings({"family":"chordChanges","verification":"strum","repeats":1,"progression":["IviIVV","IIVV","iiVI"][chord_round%3]}))
                    for step in lesson["steps"][:4]:
                        targets.append({"name":step["chord"],"notes":step["chordNotes"],"positions":[{"string":len(tuning)-p["string"],"fret":p["fret"]} for p in step["positions"]]})
            if any(p["fret"]>config["frets"]-config["capo"] for t in targets for p in t["positions"]):raise ValueError("Move the capo lower to leave room for the calibration chord shapes")
            if any(not 20<=self.detector.config["reference"]*2**((n-69)/12)<=2000 for t in targets for n in t["notes"]):raise ValueError("Calibration chords must stay inside the 20–2000 Hz detection range")
            original=dict(self.detector.config)
            self.detector.configure({"mode":"training","tuning":tuning,"minimum":max(20,min(200,self.detector.config["reference"]*2**((min(tuning)-69)/12)*.85)),"expectedChord":[]})
            self.instrument_original=original
            self.instrument_calibration=instrument_module.Walkthrough(profile["id"],tuning,self.detector.config["reference"],min(24,config["frets"]-config["capo"]),mode,targets,self.detector.config["gate"],previous)
            if not self.instrument_calibration.targets:
                self.cancel_instrument("No playable calibration targets in this tuning.")
                raise ValueError("Choose a tuning within MIDI 12–95 for calibration")
            self.instrument_calibration.arm(self.frame,self.rate or 48000)
            self.instrument_notice="";self.expected_frame=None;self.detector.chord_threshold=.12
        else:
            session=self.instrument_calibration
            if not session or payload.get("id")!=session.id or not profile or profile["id"]!=session.profile:raise ValueError("Calibration expired or the player changed; start again")
            if command=="instrument/cancel":self.cancel_instrument()
            elif command=="instrument/capture":session.arm(self.frame,self.rate or 48000)
            elif command=="instrument/pause":session.pause()
            elif command=="instrument/save":
                if session.index!=len(session.targets):raise ValueError("Capture all examples before saving")
                model,_=session.build()
                if not instrument_module.valid(model):raise ValueError("The captured examples are incomplete; repeat calibration")
                before=profile["settings"].get("instrument")
                profile["settings"]["instrument"]=model
                try:save_json(self.profile_file,self.store)
                except Exception:
                    if before is None:profile["settings"].pop("instrument",None)
                    else:profile["settings"]["instrument"]=before
                    raise
                self.cancel_instrument("Guitar examples saved. Keep the same guitar, pickup, tuning and input; recalibrate when they change.")
            else:raise ValueError("Unknown guitar calibration command")
        return self.state()

    def configure(self, patch):
        config = detection_module.configuration(patch, self.detector.config)
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        if profile:
            before=json.loads(json.dumps(profile["settings"]))
            try:profile["settings"]["detection"]=config;save_json(self.profile_file,self.store)
            except Exception:profile["settings"]=before;raise
        self.checks.cancel("Detector settings changed; restart the check")
        self.checks.noise=None;self.detector.configure(config);self.pending_events.clear()
        return config

    def lab_config(self):
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        if profile:
            return music_module.settings({"handedness": profile["settings"].get("handedness", "right")}, profile["settings"].get("lab", {}))
        return self.preview_lab

    def settle_practice(self):
        if not self.practice or not self.practice.result:
            return
        result = self.practice.result
        if not self.practice_restored:
            self.detector.configure(self.practice.original_detector)
            self.pending_events.clear()
            self.practice_restored = True
        if result["id"] == self.practice_saved or time.monotonic() < self.practice_save_retry:
            return
        profile = next((item for item in self.store["profiles"] if item["id"] == result["profile"]), None)
        try:
            if profile and not result["simulated"]:
                recorder = studies_module.record if result["type"]=="studies" else listening_module.record if result["type"] == "listening" else repertoire_module.record if result["type"] == "repertoire" else arcade_module.record if result["type"] == "arcade" else harmony_module.record if result["type"] == "harmony" else rhythm_module.record if result["type"] == "rhythm" else practice_module.record
                recorder(profile["progress"], result)
                save_json(self.profile_file, self.store)
            self.practice_saved = result["id"]
            self.practice_error = ""
        except OSError as error:
            self.practice_error = "Couldn't save practice progress. Check the Pi's storage: " + str(error)
            self.practice_save_retry = time.monotonic() + 1

    def stop_practice(self, reason="Stopped by player"):
        if self.practice and self.practice.active:
            self.practice.finish(False, reason)
        self.settle_practice()

    def arcade_config(self):
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        return arcade_module.settings({}, profile["settings"].get("arcade", {})) if profile else self.preview_arcade

    def arcade_command(self, command, payload):
        if command == "arcade/catalog":
            return {"catalog": arcade_module.catalog(), "settings": self.arcade_config()}
        if command == "arcade/settings":
            if self.practice and self.practice.active:
                raise ValueError("Finish the current session before changing arcade settings")
            config = arcade_module.settings(payload.get("settings", {}), self.arcade_config())
            profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
            if profile:
                before = json.loads(json.dumps(profile["settings"]))
                try:
                    profile["settings"]["arcade"] = config
                    save_json(self.profile_file, self.store)
                except Exception:
                    profile["settings"] = before
                    raise
            else:
                self.preview_arcade = config
            return {"settings": config}
        if command == "arcade/start":
            if self.arcade_config()["game"] in arcade_module.REPERTOIRE_GAMES:
                if not self.repertoire_config()["tuningConfirmed"]:raise ValueError("Confirm your guitar tuning on the Repertoire page first")
                return self.lab_command("practice/start",payload,arcade_options=self.arcade_config(),extension_lesson=self.repertoire_game_plan())
            return self.lab_command("practice/start", payload, arcade_options=self.arcade_config())
        if command == "arcade/preview":
            if self.practice and self.practice.active: raise ValueError("Finish the active session before generating another game")
            seed = music_module.integer(payload.get("seed", 0), 0, 2147483647, "Seed")
            return {"plan": self.repertoire_game_plan() if self.arcade_config()["game"] in arcade_module.REPERTOIRE_GAMES else arcade_module.plan(self.lab_config(), self.arcade_config(), seed)}
        if command == "arcade/progress":
            profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
            progress = profile["progress"] if profile else {}
            return {"profile": profile["id"] if profile else "", "totals": progress.get("arcadeTotals", {}),
                    "bests": progress.get("arcadeBests", {}), "recent": progress.get("arcadeSessions", [])[-20:], "error": self.practice_error}
        if command == "arcade/hint":
            if not self.practice or not self.practice.active or self.practice.plan.get("arcade") is None or payload.get("id") != self.practice.id:
                raise ValueError("This arcade session is no longer active")
            self.practice.hints += 1
            if self.practice.game == "memoryTrail":
                self.practice.begin_preview(self.practice.frame)
            return self.state()
        raise ValueError("Unknown arcade command")

    def harmony_config(self):
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        return harmony_module.settings({}, profile["settings"].get("harmony", {})) if profile else self.preview_harmony

    def harmony_command(self, command, payload):
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        if command == "harmony/catalog": return {"catalog": harmony_module.catalog(), "settings": self.harmony_config()}
        if command == "harmony/settings":
            if self.practice and self.practice.active: raise ValueError("Finish the current session before changing the pathway")
            config = harmony_module.settings(payload.get("settings", {}), self.harmony_config())
            if profile:
                before = json.loads(json.dumps(profile["settings"]))
                try:
                    profile["settings"]["harmony"] = config
                    save_json(self.profile_file, self.store)
                except Exception:
                    profile["settings"] = before
                    raise
            else: self.preview_harmony = config
            return {"settings": config}
        if command == "harmony/preview":
            if self.practice and self.practice.active: raise ValueError("Finish the active session before generating a different study")
            seed = music_module.integer(payload.get("seed", 0), 0, 2147483647, "Seed")
            return {"plan": harmony_module.plan(self.lab_config(), self.harmony_config(), seed)}
        if command == "harmony/start": return self.lab_command("practice/start", payload, harmony_options=self.harmony_config())
        if command == "harmony/progress":
            progress = profile["progress"] if profile else {}
            return {"profile": profile["id"] if profile else "", "totals": progress.get("harmonyTotals", {}),
                    "recent": progress.get("harmonySessions", [])[-20:], "error": self.practice_error}
        if command == "harmony/review":
            if self.practice and self.practice.active: raise ValueError("Finish the active session before saving a self-assessment")
            if not profile: raise ValueError("Choose the player who owns this result")
            result = next((item for item in profile["progress"].get("harmonySessions", []) if item["id"] == payload.get("id")), None)
            if not result: raise ValueError("This player's retained training result was not found")
            ratings = payload.get("ratings")
            if not isinstance(ratings, dict) or set(ratings) != {"clean", "relaxed", "muting"}: raise ValueError("Rate clarity, relaxation and muting")
            for key, value in ratings.items(): music_module.integer(value, 1, 5, key)
            previous = result.get("review")
            try:
                result["review"] = {"ratings": dict(ratings), "created": time.time(), "method": "self-assessed"}
                save_json(self.profile_file, self.store)
            except Exception:
                result["review"] = previous
                raise
            return {"review": result["review"]}
        raise ValueError("Unknown harmony/technique command")

    def rhythm_config(self):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        return rhythm_module.settings({},profile["settings"].get("rhythm",{})) if profile else self.preview_rhythm

    def rhythm_command(self,command,payload):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        if command=="rhythm/catalog":return {"catalog":rhythm_module.catalog(),"settings":self.rhythm_config()}
        if command=="rhythm/settings":
            if self.practice and self.practice.active:raise ValueError("Finish the active session before changing rhythm settings")
            config=rhythm_module.settings(payload.get("settings",{}),self.rhythm_config())
            if profile:
                before=json.loads(json.dumps(profile["settings"]))
                try:
                    profile["settings"]["rhythm"]=config;save_json(self.profile_file,self.store)
                except Exception:profile["settings"]=before;raise
            else:self.preview_rhythm=config
            return {"settings":config}
        if command=="rhythm/preview":
            if self.practice and self.practice.active:raise ValueError("Finish the active session before previewing another pattern")
            return {"plan":rhythm_module.plan(self.lab_config(),self.rhythm_config())}
        if command=="rhythm/start":return self.lab_command("practice/start",payload,rhythm_options=self.rhythm_config())
        if command=="rhythm/arm":
            if not self.practice or not self.practice.active or not self.practice.plan.get("rhythm") or payload.get("id")!=self.practice.id:raise ValueError("This rhythm session is no longer waiting to arm")
            self.practice.arm();return self.state()
        if command=="rhythm/progress":
            progress=profile["progress"] if profile else {}
            return {"profile":profile["id"] if profile else "","totals":progress.get("rhythmTotals",{}),"recent":progress.get("rhythmSessions",[])[-20:],"error":self.practice_error}
        raise ValueError("Unknown rhythm command")

    def lab_command(self, command, payload, arcade_options=None, harmony_options=None, rhythm_options=None, extension_lesson=None):
        config = self.lab_config()
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        if command == "lab/catalog":
            return {"catalog": music_module.catalog(), "lab": config}
        if command in ("lab/settings", "lab/preview"):
            if self.practice and self.practice.active and command == "lab/settings":
                raise ValueError("Stop practice before changing the exercise settings")
            config = music_module.settings(payload.get("settings", {}), config)
            if command == "lab/settings":
                if profile:
                    before = json.loads(json.dumps(profile["settings"]))
                    try:
                        profile["settings"]["lab"] = config
                        profile["settings"]["handedness"] = config["handedness"]
                        save_json(self.profile_file, self.store)
                    except Exception:
                        profile["settings"] = before
                        raise
                else:
                    self.preview_lab = config
            seed = music_module.integer(payload.get("seed", 0), 0, 2147483647, "Seed")
            lesson, error = None, ""
            try:
                lesson = music_module.plan(config, seed)
            except ValueError as exception:
                error = str(exception)
            return {"lab": config, "board": music_module.positions(config), "neck":music_module.positions({**config,"fromFret":0,"toFret":config["frets"]-config["capo"],"scalePosition":""}),"positions":music_module.scale_positions(config), "plan": lesson, "planError": error}
        if command == "practice/progress":
            progress = profile["progress"] if profile else {}
            return {"totals": progress.get("practiceTotals", {}), "recent": progress.get("practiceSessions", [])[-20:],
                    "profile": profile["id"] if profile else "", "error": self.practice_error}
        if command == "practice/hint":
            if not self.practice or not self.practice.active or payload.get("id") != self.practice.id:
                raise ValueError("This practice session is no longer active")
            self.practice.hints += 1
            return self.state()
        if command == "practice/stop":
            if not self.practice or payload.get("id") != self.practice.id:
                raise ValueError("This practice session is no longer active")
            self.stop_practice()
            return self.state()
        if command == "practice/start":
            if not profile:
                raise ValueError("Create or select a player first so progress can be saved")
            if self.setup or self.checks.active or self.checks.noise:
                raise ValueError("Finish or cancel setup/input checks before starting practice")
            if self.practice and self.practice.active:
                raise ValueError("Stop the current practice session first")
            self.settle_practice()
            if self.practice_error or self.check_save_error:
                raise ValueError(self.practice_error or self.check_save_error)
            if not self.detector.context:
                raise ValueError("Guitar-graded practice needs the native detector on the Pi. You can explore the fretboard and preview patterns here.")
            seed = music_module.integer(payload.get("seed", 0), 0, 2147483647, "Seed")
            lesson = extension_lesson if extension_lesson is not None else rhythm_module.plan(config,rhythm_options,seed) if rhythm_options is not None else harmony_module.plan(config, harmony_options, seed) if harmony_options is not None else arcade_module.plan(config, arcade_options, seed) if arcade_options is not None else music_module.plan(config, seed)
            config = lesson["settings"]
            reference = self.detector.config["reference"]
            if "listening" in lesson or "repertoire" in lesson or "study" in lesson:
                for cue in lesson.get("guide",{}).get("cues",[]):
                    if cue["voice"]>0:cue["frequency"]*=reference/440
                    if not 30<=cue["frequency"]<=2500:raise ValueError("Guide pitches are outside 30–2500 Hz at this tuning reference; choose a higher range or another track")
            for step in lesson["steps"]:
                if not any(20 <= reference * 2 ** ((note - 69) / 12) <= 2000 for note in step["accepts"]):
                    raise ValueError("Some targets are outside the detector's 20–2000 Hz range. Choose another fret range or tuning.")
                if any(not 20 <= reference * 2 ** ((note - 69) / 12) <= 2000 for note in step.get("chordNotes", []) + ([step["base"]] if "base" in step else [])):
                    raise ValueError("This voicing/trajectory reaches outside 20–2000 Hz. Change the tuning or range.")
            session_class = studies_module.session_class(lesson) if "study" in lesson else arcade_module.session_class(lesson) if arcade_options is not None else listening_module.session_class(lesson) if "listening" in lesson else repertoire_module.session_class(lesson) if "repertoire" in lesson else rhythm_module.Session if rhythm_options is not None else harmony_module.Session if harmony_options is not None else practice_module.Session
            # Plan generation may outlast the bounded analysis queue. Start from
            # the next fresh block rather than grading the preview's backlog gap.
            self.expected_frame = None
            self.last_transport_end = None
            self.last_playing = False
            self.last_audio = time.monotonic()
            self.input_stale = False
            self.practice = session_class(lesson, profile["id"], self.simulated, self.detector.config)
            self.practice_restored = False
            targets = [note for step in lesson["steps"] for note in step["accepts"] + step.get("chordNotes", []) + ([step["base"]] if "base" in step else [])]
            minimum = max(20, min(200, reference * 2 ** ((min(targets) - 69) / 12) * .85))
            if config["mode"]=="free":minimum=max(20,min(200,reference*2**((min(c[0] for c in config["courses"])+config["capo"]-69)/12)*.85))
            self.detector.configure({"mode": "onset" if lesson.get("rhythm",{}).get("verification")=="onset" else "training" if config["mode"]=="free" or any(step.get("targetKind") == "chord" for step in lesson["steps"]) else "pitch", "tuning": [course[0] + config["capo"] for course in config["courses"]], "minimum": minimum, "maximum": 2000})
            self.pending_events.clear()
            return self.state()
        raise ValueError("Unknown Fretboard Lab or practice command")

    def listening_config(self):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        return listening_module.settings({},profile["settings"].get("listening",{})) if profile else self.preview_listening

    def listening_command(self,command,payload):
        config=self.listening_config();profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        if command=="listening/catalog":return {"settings":config,"families":listening_module.FAMILIES,"jams":sorted(listening_module.JAMS)}
        if command=="listening/progress":
            progress=profile["progress"] if profile else {}
            return {"profile":self.store["active"],"totals":progress.get("listeningTotals",{}),"recent":progress.get("listeningSessions",[])[-20:],"reviews":progress.get("listeningReview",{}),"error":self.practice_error}
        if command=="listening/replay":
            if not self.practice or not self.practice.active or payload.get("id")!=self.practice.id or not hasattr(self.practice,"replay"):raise ValueError("This listening model is no longer active")
            self.practice.replay();return self.state()
        if command=="listening/answer":
            if not self.practice or not self.practice.active or not self.practice.plan.get("listening") or payload.get("id")!=self.practice.id or not hasattr(self.practice,"answer"):raise ValueError("This listening question is no longer active")
            self.practice.answer(payload.get("answer"));return self.state()
        if self.practice and self.practice.active:raise ValueError("Finish the current session before changing listening exercises")
        if command=="listening/settings":
            config=listening_module.settings(payload.get("settings",{}),config)
            if profile:
                before=json.loads(json.dumps(profile["settings"]))
                try:profile["settings"]["listening"]=config;save_json(self.profile_file,self.store)
                except Exception:profile["settings"]=before;raise
            else:self.preview_listening=config
            return {"settings":config}
        if command in ("listening/preview","listening/start"):
            seed=music_module.integer(payload.get("seed",0),0,2147483647,"Seed")
            lesson=listening_module.plan(self.lab_config(),config,seed)
            if command=="listening/preview":return {"plan":lesson}
            return self.lab_command("practice/start",payload,extension_lesson=lesson)
        raise ValueError("Unknown listening command")

    def studies_config(self):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        return studies_module.settings(profile["settings"].get("studies",{}) if profile else getattr(self,"preview_studies",{}))

    def studies_command(self,command,payload):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        config=self.studies_config()
        if command=="studies/catalog":return {"catalog":list(studies_module.CATALOG.values()),"settings":config,"profile":self.store["active"]}
        if command=="studies/progress":
            progress=profile["progress"] if profile else {};return {"profile":self.store["active"],"practice":progress.get("studiesTotals",{}),"games":progress.get("studyGameTotals",{}),"recent":sorted(progress.get("studiesSessions",[])[-20:]+progress.get("studyGameSessions",[])[-20:],key=lambda r:r["created"])[-30:],"error":self.practice_error}
        if command in ("studies/answer","studies/listen"):
            if not self.practice or not self.practice.active or not self.practice.plan.get("study") or self.practice.profile!=self.store["active"] or payload.get("id")!=self.practice.id:raise ValueError("This lesson has ended or changed")
            if command=="studies/answer":
                if not hasattr(self.practice,"answer"):raise ValueError("This lesson grades playing rather than answer choices")
                self.practice.answer(payload.get("index"),payload.get("answer"));return self.state()
            if self.practice.plan.get("rhythm"):raise ValueError("Clocked lessons play their model through the engine")
            target=self.practice.target();question=target.get("question") if target else None
            if not question or time.monotonic()<self.practice.preview_until:raise ValueError("Wait for the model to finish, or choose the next question")
            count=self.practice.model_counts.get(target["index"],0)+1;self.practice.model_counts[target["index"]]=count
            if count>1 or self.practice.plan["study"]["options"]["variant"]=="challenge":self.practice.hints+=1
            self.practice.preview_until=time.monotonic()+len(question["notes"])*.42+.3
            return {"notes":question["notes"],"seconds":len(question["notes"])*.42+.3,"id":self.practice.id}
        if self.setup or self.checks.active or self.checks.noise or self.practice and self.practice.active:raise ValueError("Finish the current training or setup first")
        if command=="studies/settings":
            config=studies_module.settings(payload.get("settings",{}),config)
            if profile:
                previous=profile["settings"].get("studies")
                try:profile["settings"]["studies"]=config;save_json(self.profile_file,self.store)
                except Exception:
                    if previous is None:profile["settings"].pop("studies",None)
                    else:profile["settings"]["studies"]=previous
                    raise
            else:self.preview_studies=config
            return {"settings":config}
        if command=="studies/preview":return {"plan":studies_module.plan(self.lab_config(),config)}
        if command=="studies/start":return self.lab_command("practice/start",{},extension_lesson=studies_module.plan(self.lab_config(),config))
        raise ValueError("Unknown interactive lesson command")

    def learning_command(self,command,payload):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        progress=profile["progress"] if profile else {}
        prefs=learning_module.preferences(profile["settings"].get("learning",{})) if profile else learning_module.preferences({})
        modules={"harmony":harmony_module,"rhythm":rhythm_module,"arcade":arcade_module,"listening":listening_module,"repertoire":repertoire_module,"studies":studies_module}
        def context(page,result=None):
            lab=json.loads(json.dumps(result.get("settings",{}) if result else self.lab_config()))
            lab["bpm"]=round(lab.get("bpm",80));lab["maximumBpm"]=max(lab["bpm"],lab.get("maximumBpm",180))
            value={"lab":music_module.settings(lab)}
            ns="studies" if page=="lessons" else "listening" if page=="improvisation" else page
            if ns in modules:
                source=result.get("study",{}).get("options",{}) if result and ns=="studies" else result.get("repertoire",{}).get("options",{}) if result and ns=="repertoire" else result.get(ns+"Settings",{}) if result else getattr(self,ns+"_config")()
                value[ns]=modules[ns].settings(source)
            return value
        recent=max((r for ns in ("practice","harmony","rhythm","arcade","listening","repertoire","studies","studyGame") for r in progress.get(ns+"Sessions",[])),key=lambda r:r.get("created",0),default=None)
        route=(recent.get("type","practice") if recent else "practice")
        if route=="studies":route="lessons"
        if recent and route=="listening" and recent.get("family") in listening_module.JAMS:route="improvisation"
        if payload.get("profile") is not None and payload["profile"]!=self.store["active"]:raise ValueError("Player changed; reopen this lesson")
        if command=="learning/guidance":
            key=learning_module.guided_key(self.lab_config())
            runs=[r for r in progress.get("practiceSessions",[]) if r.get("guided",{}).get("key")==key]
            return {"profile":self.store["active"],"key":key,"checkpoint":prefs["guided"].get(key,{"stage":"chunk","section":0}),"runs":runs[-12:]}
        if command=="learning/catalog":
            return {"profile":self.store["active"],"paths":learning_module.PATHS,"preferences":prefs,"last":{"title":recent["title"],"page":route} if recent else None,"trouble":learning_module.trouble(progress,self.lab_config(),music_module.positions({**self.lab_config(),"fromFret":0,"toFret":self.lab_config()["frets"]-self.lab_config()["capo"],"scalePosition":""}))}
        if not profile:raise ValueError("Create or choose a player in Settings first")
        if self.setup or self.checks.active or self.checks.noise or self.practice and self.practice.active:raise ValueError("Finish the current training or setup first")
        before=json.loads(json.dumps(profile["settings"]))
        try:
            if command=="learning/favorite":
                page=payload.get("page");name=payload.get("name")
                if page not in ("practice","harmony","rhythm","arcade","listening","improvisation","repertoire","lessons") or not isinstance(name,str) or not 1<=len(name.strip())<=80:raise ValueError("Name the current exercise (up to 80 characters)")
                prefs["favorites"].append({"id":uuid.uuid4().hex,"name":name.strip(),"page":page,"settings":context(page)})
            elif command=="learning/remove":prefs["favorites"]=[f for f in prefs["favorites"] if f["id"]!=payload.get("id")]
            elif command=="learning/reviewed":
                ident=payload.get("id")
                if not isinstance(payload.get("reviewed"),bool):raise ValueError("Choose whether the step was reviewed")
                prefs["done"]=[i for i in prefs["done"] if i!=ident]+([ident] if payload["reviewed"] else [])
            elif command=="learning/apply":
                if payload.get("resume"):
                    if not recent:raise ValueError("Complete a live practice session before resuming an exercise")
                    values=context(route,recent)
                elif payload.get("favorite"):
                    item=next((f for f in prefs["favorites"] if f["id"]==payload["favorite"]),None)
                    if not item:raise ValueError("Favourite not found")
                    route=item["page"];values=item["settings"]
                else:
                    path=learning_module.PATHS.get(payload.get("path"),{});item=next((s for s in path.get("steps",[]) if s["id"]==payload.get("step")),None)
                    if not item:raise ValueError("Choose a learning step")
                    route=item["page"];values={"lab":music_module.settings({"mode":"wait","click":False,"bpm":60,"duration":0,"rounds":1,"ladder":False,"scalePosition":"","connectPosition":False,**item.get("lab",{})},self.lab_config())}
                    if "threeNpsPosition" in item:
                        lab=values["lab"];shapes=music_module.scale_positions(lab)
                        index=next((i for i,p in enumerate(shapes) if p["number"]==item["threeNpsPosition"]),None)
                        if index is None:raise ValueError("This 3NPS shape does not fit the instrument; choose another position, tuning or capo in Lab")
                        chosen=shapes[index];other=shapes[index+1] if lab["connectPosition"] and index+1<len(shapes) else None
                        if lab["connectPosition"] and other is None:raise ValueError("This shape has no neighbouring position on the current instrument")
                        values["lab"]=music_module.settings({"scalePosition":chosen["id"],"fromFret":chosen["fromFret"],"toFret":max(chosen["toFret"],other["toFret"] if other else 0),"strings":[]},lab)
                    for ns in ("harmony","rhythm"):
                        if ns in item:values[ns]=modules[ns].settings(item[ns])
                    if payload.get("stage")=="game" and route!="settings":
                        game="rhythmDefender" if route=="rhythm" else "chordBuilder" if route=="harmony" or item.get("lab",{}).get("family")=="formula" else "scaleRunner" if item.get("lab",{}).get("family") in ("scale","sequence","threeNps") else "noteHunt"
                        values["arcade"]=arcade_module.settings({"game":game,"difficulty":"explorer"});route="arcade"
                profile["settings"]["lab"]=music_module.settings(values["lab"])
                for ns in modules:
                    if ns in values:profile["settings"][ns]=modules[ns].settings(values[ns])
                if route=="repertoire":profile["settings"]["repertoire"]["tuningConfirmed"]=False
            elif command=="learning/checkpoint":
                key=learning_module.guided_key(self.lab_config());row={"stage":payload.get("stage"),"section":payload.get("section")}
                prefs["guided"].pop(key,None)
                if len(prefs["guided"])>=12:prefs["guided"].pop(next(iter(prefs["guided"])))
                prefs["guided"][key]=row
            elif command=="learning/guided":
                lesson=learning_module.guided_plan(self.lab_config(),payload.get("stage"),payload.get("section",0),music_module)
                return self.lab_command("practice/start",{},extension_lesson=lesson)
            elif command=="learning/drill":
                config=music_module.settings({"family":"notes","mode":"wait","click":False,"duration":0,"rounds":1,"scalePosition":"","fromFret":0,"toFret":self.lab_config()["frets"]-self.lab_config()["capo"]},self.lab_config())
                board=music_module.positions(config);rows=learning_module.trouble(progress,config,board)
                if not rows:raise ValueError("No repeated, playable trouble notes yet. Complete a few practice runs first.")
                lesson=music_module.plan(config);steps=[]
                for _ in range(4):
                    for row in rows:
                        cell=next(c for c in board if row["midi"] in c["pitches"])
                        steps.append({"index":len(steps),"midi":row["midi"],"accepts":[row["midi"]],"pitchClass":False,"note":music_module.note_name(row["midi"]),"prompt":"Slow retry · "+music_module.note_name(row["midi"]),"position":{"string":cell["string"],"fret":cell["fret"]},"alternatives":[],"finger":None,"root":config["root"]})
                lesson.update(title="Your trouble-spot notes",steps=steps,id=hashlib.sha256(json.dumps(["trouble-v1",music_module.signature(config),[r["midi"] for r in rows]]).encode()).hexdigest()[:20])
                return self.lab_command("practice/start",{},extension_lesson=lesson)
            else:raise ValueError("Unknown learning command")
            profile["settings"]["learning"]=learning_module.preferences(prefs)
            save_json(self.profile_file,self.store)
        except Exception:profile["settings"]=before;raise
        result=self.state();result["route"]=route if command=="learning/apply" else "learn";return result

    def coach_command(self,command,payload):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        progress=profile["progress"] if profile else {};prefs=profile["settings"].get("coach",{}) if profile else {}
        pathway=payload.get("pathway",prefs.get("pathway","bluesRock"));minutes=payload.get("minutes",prefs.get("minutes",15))
        if command=="coach/results":
            return {"profile":self.store["active"],"results":[{"namespace":ns,**{k:r.get(k) for k in ("id","title","created","selfReview")}} for ns in ("practice","harmony","rhythm","repertoire","listening","arcade","studies","studyGame") for r in progress.get(ns+"Sessions",[])[-20:]]}
        if command=="coach/plan":return {"profile":self.store["active"],"pathways":list(coach_module.PATHWAYS),"workout":coach_module.workout(progress,pathway,minutes)}
        if not profile:raise ValueError("Select a player first")
        if self.practice and self.practice.active or self.setup or self.checks.active or self.checks.noise:raise ValueError("Finish the active training/setup first")
        if command=="coach/review":
            namespace=payload.get("namespace")
            if namespace not in ("practice","harmony","rhythm","repertoire","listening","arcade","studies","studyGame"):raise ValueError("Choose a result category")
            result=next((r for r in progress.get(namespace+"Sessions",[]) if r["id"]==payload.get("id")),None)
            if not result:raise ValueError("This player's retained result was not found")
            ratings=payload.get("ratings",{})
            if not isinstance(ratings,dict) or set(ratings)!={"clarity","relaxation","expression"}:raise ValueError("Rate clarity, relaxation and expression")
            for k,v in ratings.items():music_module.integer(v,1,5,k)
            before=result.get("selfReview")
            try:
                result["selfReview"]={"ratings":ratings,"note":str(payload.get("note",""))[:500],"recordingReference":str(payload.get("recordingReference",""))[:160],"created":time.time(),"method":"self-assessed"};save_json(self.profile_file,self.store)
            except Exception:
                if before is None:result.pop("selfReview",None)
                else:result["selfReview"]=before
                raise
            return {"saved":True}
        workout=coach_module.workout(progress,pathway,minutes)
        before=json.loads(json.dumps(profile["settings"]))
        try:
            profile["settings"]["coach"]={"pathway":pathway,"minutes":minutes}
            if command=="coach/apply":
                item=next((r for r in workout["items"] if r["id"]==payload.get("id")),None)
                if not item:raise ValueError("Choose a current workout item")
                if item["page"]=="practice":
                    profile["settings"]["lab"]=music_module.settings({"family":"chromatic","mode":"wait","click":False,"rounds":1,"duration":0,"ladder":False},self.lab_config())
                elif item["page"]=="arcade":
                    profile["settings"]["arcade"]=arcade_module.settings({"game":"noteHunt","difficulty":"explorer"},self.arcade_config())
                else:
                    module={"harmony":harmony_module,"rhythm":rhythm_module,"listening":listening_module}[item["page"]]
                    profile["settings"][item["page"]]=module.settings({"family":item["family"]},profile["settings"].get(item["page"],{}))
            elif command=="coach/review-due":
                review=progress.get("listeningReview",{}).get(payload.get("id"))
                if not review:raise ValueError("Review item no longer exists")
                profile["settings"]["lab"]=music_module.settings({"root":review["root"],"scale":review["scale"]},self.lab_config())
                profile["settings"]["listening"]=listening_module.settings({"family":review["family"]},self.listening_config())
                item={"page":"listening"}
            elif command!="coach/settings":raise ValueError("Unknown coach command")
            save_json(self.profile_file,self.store)
        except Exception:profile["settings"]=before;raise
        result=self.state();result["route"]=item["page"] if command in ("coach/apply","coach/review-due") else "coach"
        if result["route"]=="listening" and self.listening_config()["family"] in listening_module.JAMS:result["route"]="improvisation"
        return result

    def backup_command(self,command,payload):
        if command=="backup/cancel":self.backup.clear(payload.get("id"));return {"cancelled":True}
        if self.practice and self.practice.active or self.setup or self.checks.active or self.checks.noise:raise ValueError("Finish training/setup before transferring a backup")
        if command=="backup/export":return self.backup.export(self.store,self.repertoire)
        if command=="backup/read":return self.backup.read(payload)
        if command=="backup/begin":return self.backup.begin(payload,self.store["active"])
        if command=="backup/chunk":return self.backup.chunk(payload,self.store["active"])
        if command=="backup/restore":
            token=payload.get("id")
            if payload.get("confirm")!="restore-as-new-players":raise ValueError("Confirm restoring as new players; current players are kept")
            if token in self.backup.finished:return self.backup.finished[token]
            value=self.backup.content(payload,self.store["active"]);profiles,scores=backup_module.validate(value)
            if len(profiles)+len(self.store["profiles"])>32:raise ValueError("Restored and existing players exceed the 32-player limit")
            checked=[score_module.canonical(score) for score in scores]
            restored=[]
            for source in profiles:
                item=json.loads(json.dumps(source));item["id"]=uuid.uuid4().hex;item["name"]=(item["name"]+" (restored)")[:64];settings=item["settings"]
                item["progress"].setdefault("schema",1);item["progress"].setdefault("sessions",[]);item["progress"].setdefault("skills",{})
                if "coach" in settings:coach_module.workout({},settings["coach"].get("pathway","bluesRock"),settings["coach"].get("minutes",15))
                if "learning" in settings:settings["learning"]=learning_module.preferences(settings["learning"])
                if "detection" in settings:settings["detection"]=detection_module.configuration(settings["detection"])
                if "instrument" in settings and not instrument_module.valid(settings["instrument"]):raise ValueError("Invalid guitar calibration in backup")
                guitars_module.validate(settings,detection_module.configuration,music_module.settings,instrument_module.valid)
                for key,module in (("studies",studies_module),("lab",music_module),("harmony",harmony_module),("rhythm",rhythm_module),("arcade",arcade_module),("repertoire",repertoire_module),("listening",listening_module)):
                    if key in settings:settings[key]=module.settings(settings[key])
                if "repertoire" in settings:settings["repertoire"]["tuningConfirmed"]=False
                for key,rows in item["progress"].items():
                    if key=="sessions" or key.endswith("Sessions"):
                        for result in rows:result["profile"]=item["id"]
                restored.append(item)
            before=json.loads(json.dumps(self.store));existing={p.stem for p in self.repertoire.folder.glob("*.json")};added=[];before_index=json.loads(json.dumps(self.repertoire.cache))
            try:
                for score in checked:
                    ident=self.repertoire.add(score)["id"]
                    if ident not in existing:added.append(ident)
                self.store["profiles"].extend(restored);save_json(self.profile_file,self.store)
            except Exception:
                self.store=before
                for ident in added:self.repertoire.path(ident).unlink(missing_ok=True)
                self.repertoire.cache=before_index
                try:self.repertoire.save_index()
                except OSError:pass
                raise
            result={"restoredPlayers":len(restored),"restoredScores":len(checked)};self.backup.finished={token:result};self.backup.clear(token);return result
        raise ValueError("Unknown backup command")

    def repertoire_game_plan(self):
        options=self.arcade_config();config=self.repertoire_config()
        config.update(mode="timed" if options["game"]=="riffHighway" else "wait",strategy="continuous",loops=1,poly="melody")
        lesson=self.repertoire_plan(config);lesson["arcade"]=options
        lesson["id"]=hashlib.sha256(json.dumps([4,lesson["id"],{k:options[k] for k in ("game","difficulty")}],sort_keys=True).encode()).hexdigest()[:20]
        lesson["settings"]["toleranceCents"]=arcade_module.DIFFICULTIES[options["difficulty"]]["cents"]
        return lesson

    def repertoire_tuning_key(self):
        lab=self.lab_config()
        return "lab:"+hashlib.sha256(json.dumps([lab["courses"],lab["capo"]]).encode()).hexdigest()[:20]

    def repertoire_config(self):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        value=repertoire_module.settings({},profile["settings"].get("repertoire",{})) if profile else self.preview_repertoire
        if not value["piece"]:value.update(piece=self.original_piece,track="guitar")
        if value["tuningConfirmed"] and value["tuningKey"] not in ("file",self.repertoire_tuning_key()):value["tuningConfirmed"]=False
        return value

    def repertoire_plan(self,options=None):
        config=options or self.repertoire_config()
        score=self.repertoire.get(config["piece"])
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        edits=profile["settings"].get("repertoireFingerings",{}).get(config["piece"]+":"+config["track"],{}) if profile else {}
        return repertoire_module.plan(score,config["piece"],self.lab_config(),config,edits)

    def repertoire_command(self,command,payload):
        profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        config=self.repertoire_config()
        if command=="repertoire/catalog" and self.practice and self.practice.active and self.repertoire.cache is None:raise ValueError("Finish training before rebuilding the library index")
        if command=="repertoire/catalog":return {"library":self.repertoire.listing(),"settings":config,"strategies":repertoire_module.STRATEGIES}
        if command=="repertoire/get":
            if self.practice and self.practice.active:raise ValueError("Finish training before loading another score")
            ident=payload.get("id",config["piece"]);return {"piece":self.repertoire.summary(ident,self.repertoire.get(ident))}
        if command=="repertoire/progress":
            progress=profile["progress"] if profile else {}
            return {"profile":self.store["active"],"totals":progress.get("repertoireTotals",{}),"recent":progress.get("repertoireSessions",[])[-20:],"passages":progress.get("repertoirePassages",{}),"error":self.practice_error}
        if self.practice and self.practice.active:raise ValueError("Finish the current session before changing repertoire or importing")
        if self.setup or self.checks.active or self.checks.noise:raise ValueError("Finish setup/input checks first")
        if command=="repertoire/import/cancel":self.repertoire.cancel(payload.get("id"));return {"cancelled":True}
        if command.startswith("repertoire/import/"):
            if not profile:raise ValueError("Select a player before importing")
            action=command.rsplit("/",1)[-1]
            if action not in ("begin","chunk","finish"):raise ValueError("Unknown import action")
            return getattr(self.repertoire,action)(payload,profile["id"])
        if command=="repertoire/settings":
            config=repertoire_module.settings(payload.get("settings",{}),config)
            if config["tuningConfirmed"]:
                score=self.repertoire.get(config["piece"]);track=next((t for t in score["tracks"] if t["id"]==config["track"]),None)
                if not track:raise ValueError("Choose a track before confirming tuning")
                config["tuningKey"]="file" if config["fileTuning"] and track["courses"] else self.repertoire_tuning_key()
            if profile:
                previous=profile["settings"].get("repertoire")
                try:profile["settings"]["repertoire"]=config;save_json(self.profile_file,self.store)
                except Exception:
                    if previous is None:profile["settings"].pop("repertoire",None)
                    else:profile["settings"]["repertoire"]=previous
                    raise
            else:self.preview_repertoire=config
            return {"settings":config}
        if command=="repertoire/delete":
            ident=payload.get("id")
            if payload.get("confirm")!=ident:raise ValueError("Confirm the exact practice copy to remove")
            if ident==self.original_piece:raise ValueError("The original starter study remains available")
            self.repertoire.delete(ident);return {"deleted":ident}
        if command=="repertoire/fingering":
            if not profile:raise ValueError("Select a player first")
            lesson=self.repertoire_plan();index=music_module.integer(payload.get("index"),0,len(lesson["steps"])-1,"Target")
            note=music_module.integer(payload.get("note",0),0,len(lesson["steps"][index]["positions"])-1,"Chord note")
            target=lesson["steps"][index]["positions"][note];string=music_module.integer(payload.get("string"),0,len(lesson["settings"]["courses"])-1,"String")
            fret=music_module.integer(payload.get("fret"),0,lesson["settings"]["frets"]-lesson["settings"]["capo"],"Fret")
            if target["midi"] not in [p+fret+lesson["settings"]["capo"] for p in lesson["settings"]["courses"][string]]:raise ValueError("That string/fret does not produce the target pitch")
            before=json.loads(json.dumps(profile["settings"]))
            try:
                edits=profile["settings"].setdefault("repertoireFingerings",{});key=config["piece"]+":"+config["track"]
                if key not in edits and len(edits)>=64:raise ValueError("Fingering storage holds 64 tracks")
                edits.setdefault(key,{})[target["editKey"]]={"string":string,"fret":fret}
                if sum(len(v) for v in edits.values())>2048:raise ValueError("Fingering storage holds 2048 edits per player")
                lesson=self.repertoire_plan()
                save_json(self.profile_file,self.store)
            except Exception:profile["settings"]=before;raise
            return {"plan":lesson}
        if command=="repertoire/preview":return {"plan":self.repertoire_plan()}
        if command=="repertoire/start":
            if not config["tuningConfirmed"]:raise ValueError("Review the tuning/capo and confirm your guitar matches before starting")
            return self.lab_command("practice/start",payload,extension_lesson=self.repertoire_plan())
        raise ValueError("Unknown repertoire command")

    def cancel_setup(self, notice="Setup stopped. Your previous settings were kept."):
        if self.setup is None:
            return
        original = self.setup.original
        self.setup_version += 1
        self.setup = None
        self.checks.noise = None
        self.checks.noise_result = None
        self.checks.cancel("Guided setup stopped")
        if self.checks.result:
            self.saved_result = self.checks.result["id"]
        self.checks.result = None
        self.detector.configure(original)
        self.pending_events.clear()
        self.setup_notice = notice

    def setup_command(self, command, payload):
        profile = next((item for item in self.store["profiles"] if item["id"] == self.store["active"]), None)
        if command == "setup/dismiss":
            if self.setup:
                raise ValueError("Stop the current setup first")
            if profile:
                profile["settings"]["setupSkipped"] = True
            else:
                self.store["setupDismissed"] = True
            save_json(self.profile_file, self.store)
            return self.state()
        if command == "setup/start":
            if self.setup:
                raise ValueError("Guided setup is already open. Continue it or cancel it first.")
            if not profile:
                raise ValueError("Create or select your player first")
            if not self.detector.context:
                raise ValueError("Live setup needs the native detector. Rebuild/install the current Pi-GTS package on the Pi first.")
            if self.socket is None:
                raise ValueError("Guided setup needs a live Pi-MFX input. Open Pi-GTS from Pi-MFX to set up your guitar.")
            if self.simulated:
                raise ValueError("Turn off simulated input before setting up your guitar")
            if self.checks.active or self.checks.noise:
                raise ValueError("Stop the current input check before starting setup")
            self.housekeeping()
            patch = {key: payload[key] for key in ("tuning", "reference", "minimum") if key in payload}
            patch.update(mode="pitch", confidence=.75, onsetRatio=2.6, expectedChord=[])
            proposed = detection_module.configuration(patch, self.detector.config)
            self.setup = setup_module.Walkthrough(profile["id"], self.detector.config, proposed, str(payload.get("label", "Your current tuning")))
            self.detector.configure(proposed)
            self.pending_events.clear()
            self.setup_notice = ""
            self.setup_version += 1
            return self.state()
        walkthrough = self.setup
        if walkthrough is None or payload.get("id") != walkthrough.id:
            raise ValueError("This setup is no longer active. Start guided setup again.")
        if command == "setup/cancel":
            self.cancel_setup()
            return self.state()
        if command == "setup/finish":
            if not profile or profile["id"] != walkthrough.profile or walkthrough.stage != "review":
                raise ValueError("Finish the connection checks before saving")
            proposed = dict(walkthrough.proposed)
            timing = walkthrough.state()["timingAvailable"]
            if payload.get("applyTiming") is True:
                if not timing:
                    raise ValueError("Repeat the timing check or keep the current timing setting")
                proposed["timingOffsetMs"] = walkthrough.timing["suggestedOffsetMs"]
            proposed = detection_module.configuration(proposed)
            # Keep disk and in-memory profile state consistent if a save fails.
            before = json.loads(json.dumps(profile["settings"]))
            try:
                profile["settings"]["detection"] = proposed
                profile["settings"]["setup"] = {"version": 1, "completed": True, "completedAt": time.time(),
                    "tuningLabel": walkthrough.label, "noiseChecked": True, "levelChecked": True,
                    "pitchChecked": True, "timingAdjusted": payload.get("applyTiming") is True}
                profile["settings"]["setupSkipped"] = False
                save_json(self.profile_file, self.store)
            except Exception:
                profile["settings"] = before
                raise
            self.detector.configure(proposed)
            self.checks.noise = None
            self.checks.result = None
            self.setup = None
            self.setup_version += 1
            self.setup_notice = "You're ready. Your guitar setup is saved for this player. You can run it again whenever your guitar or input changes."
            return self.state()
        if command != "setup/action":
            raise ValueError("Unknown guided setup action")
        action = payload.get("action")
        if action == "noise":
            walkthrough.noise = walkthrough.levels = walkthrough.pitch = walkthrough.timing = None
            walkthrough.begin("noise")
            self.checks.noise_start()
        elif action == "levels":
            if not walkthrough.noise or not walkthrough.noise.get("ok"):
                raise ValueError("Measure the quiet input first")
            walkthrough.levels = walkthrough.pitch = walkthrough.timing = None
            walkthrough.begin("levels")
        elif action == "pitch":
            if not walkthrough.levels or not walkthrough.levels.get("ok"):
                raise ValueError("Check your playing volume first")
            walkthrough.pitch = walkthrough.timing = None
            walkthrough.begin("pitch")
        elif action == "timing":
            if not walkthrough.pitch or not walkthrough.pitch.get("ok"):
                raise ValueError("Check the open-string note first")
            if not self.last_playing:
                raise ValueError("Wait for the Pi-MFX click/count-in to start, then try again")
            self.checks.result = None
            self.checks.start({"kind": "timing", "duration": 12}, self.detector.config, False,walkthrough.profile)
            walkthrough.begin("timing")
        elif action == "review":
            if not walkthrough.pitch or not walkthrough.pitch.get("ok"):
                raise ValueError("Check your open-string note first")
            if walkthrough.stage == "timing":
                self.checks.cancel("Optional timing check skipped")
                if self.checks.result:
                    self.saved_result = self.checks.result["id"]
                walkthrough.timing = None
            walkthrough.stage = "review"
        else:
            raise ValueError("Unknown guided setup step")
        self.setup_version += 1
        return self.state()

    def process_audio(self, samples, rate, frame, timeline, bpm, playing, callback_ns=0, meter=0):
        if self.checks.active and self.checks.active["kind"] == "timing":
            if not playing or (self.last_transport_end is not None and self.last_playing
                               and (timeline != self.last_transport_end or abs(bpm - self.bpm) > .001)):
                self.checks.cancel("Transport stopped, moved, or changed tempo; start the click and repeat")
        if self.expected_frame is not None and (frame != self.expected_frame or rate != self.rate):
            self.gaps += 1
            self.stop_practice("The input changed or dropped blocks; completed notes were kept")
            self.cancel_setup("The guitar input changed or dropped out. Your previous settings were kept; reconnect and run setup again.")
            if self.instrument_calibration:self.cancel_instrument("Input dropped out; saved examples were kept. Start calibration again.")
            self.detector.reset()
            self.display_hold.reset()
            self.checks.gap()
        if self.practice and self.practice.active and self.practice.mode == "timed" and self.last_transport_end is not None and self.last_playing and timeline != self.last_transport_end:
            self.stop_practice("The transport moved; repeat the phrase from a fresh count-in")
        self.expected_frame = frame + len(samples)
        self.rate, self.frame, self.timeline, self.bpm = rate, frame, timeline, bpm
        self.last_transport_end, self.last_playing = timeline + len(samples), playing
        self.peak = max(abs(sample) for sample in samples)
        self.rms = math.sqrt(sum(sample * sample for sample in samples) / len(samples))
        self.wave = list(samples[::max(1, len(samples) // 64)])[:64]
        self.last_audio = time.monotonic()
        self.input_stale = False
        self.blocks += 1
        model=self.guitar_model() if not self.instrument_calibration else None
        need_timbre=bool(self.instrument_calibration and self.instrument_calibration.mode in ("strings","both") or model and model["strings"] and self.detector.config["mode"] in ("pitch","training"))
        self.detector.set_timbre(need_timbre)
        chord_target=self.practice.target() if self.practice and self.practice.active else None
        calibrated_chord=bool(model and chord_target and chord_target.get("targetKind")=="chord" and any({n%12 for n in r["notes"]}=={n%12 for n in chord_target["chordNotes"]} for r in model["chords"]))
        self.detector.chord_threshold=model.get("chordThreshold",.12) if calibrated_chord else .12
        reading = self.detector.process(samples, rate, frame, timeline, bpm, playing, callback_ns)
        reading["stringDetection"]=self.string_tracker.update(model,reading)
        if self.detector.config["mode"]=="chord" or self.practice and self.practice.active and self.practice.target().get("targetKind")=="chord" or reading.get("chord",{}).get("identification",{}).get("tonesStable"):
            self.string_tracker.reset();reading["stringDetection"]=self.string_tracker.latest
        active_profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        context=(self.store["active"],active_profile["settings"].get("activeGuitar") if active_profile else None,self.detector.config["mode"],tuple(self.detector.config["tuning"]),self.detector.config["reference"],self.detector.config["gate"],id(model) if model else None)
        if context!=self.display_context:
            self.display_context=context;self.display_hold.reset()
        reading["display"]=self.display_hold.update(reading,self.detector.config["gate"])
        if self.instrument_calibration:self.instrument_calibration.feed(reading,self.detector.reading,detection_module._chords)
        self.pending_events.extend(reading.get("events", []))
        self.pending_events = self.pending_events[-128:]
        self.checks.feed(reading, frame, len(samples), rate, playing)
        if self.practice and self.practice.active:
            if self.practice.plan.get("rhythm"):
                self.practice.feed(reading,frame,len(samples),rate,timeline,bpm,playing,self.detector.config["gate"],meter)
            else:self.practice.feed(reading, frame, len(samples), rate, timeline, bpm, playing, self.detector.config["gate"])
        if self.setup:
            previous_stage = self.setup.stage
            self.setup.feed(reading, frame, len(samples), rate)
            if previous_stage != self.setup.stage:
                self.setup_version += 1
            if self.setup.stage == "noise" and self.checks.noise and self.checks.noise["startFrame"] is not None:
                self.setup.elapsed = (frame + len(samples) - self.checks.noise["startFrame"]) / rate
            if self.setup.stage == "noise" and self.checks.noise_result is not None:
                self.setup.noise_finished(self.checks.noise_result)
                self.setup_version += 1
                if self.setup.noise.get("ok"):
                    self.detector.configure(self.setup.proposed)
            if self.setup.stage == "timing" and self.checks.result is not None:
                self.setup.timing_finished(self.checks.result)
                self.setup_version += 1
                self.saved_result = self.checks.result["id"]

    def receive_audio(self):
        if self.socket is None:
            return
        packets = []
        for _ in range(32):
            try:
                packet, peer = self.socket.recvfrom(4096)
            except BlockingIOError:
                break
            if peer and str(peer) == str(self.runtime / "audio.sock.host"):
                self.peer = peer
            if len(packet) < HEADER_V1.size:
                continue
            values = HEADER_V1.unpack_from(packet)
            magic, version, frame, timeline, rate, count, bpm = values
            header = HEADER if version == 2 else HEADER_V1
            if magic != 0x31535447 or version not in (1, 2) or not 1 <= count <= 256 or not 8000 <= rate <= 384000:
                continue
            if len(packet) != header.size + count * 4 or not math.isfinite(bpm) or not 1 <= bpm <= 1000:
                continue
            callback_ns, flags, meter = (HEADER.unpack_from(packet)[7:10] if version == 2 else (0, 0, 0))
            samples = struct.unpack_from("<" + str(count) + "f", packet, header.size)
            if all(math.isfinite(sample) for sample in samples):
                packets.append((samples, rate, frame, timeline, bpm, bool(flags & 1), callback_ns, meter))
        newest = max((packet[2] for packet in packets), default=0)
        for packet in packets:
            if newest - packet[2] > packet[1] // 50:
                self.stale += 1
                continue
            if not self.simulated:
                self.process_audio(*packet)
        self.publish()

    def simulate_audio(self):
        if not self.simulated:
            return
        now = time.monotonic()
        if now < self.sim_next:
            return
        if now - self.sim_next > 0.1:
            self.sim_next = now
            self.expected_frame = None
            self.detector.reset()
            self.checks.gap()
        # At most ~20 ms per pass, so simulator catch-up never monopolizes RPC.
        for _ in range(4):
            if self.sim_next > now:
                break
            rate, count, frame = 48000, 256, self.sim_frame
            frequency = self.detector.config["reference"] * 2 ** ((self.simulation["midi"] - 69 + self.simulation["cents"] / 100) / 12)
            period = 60 / self.simulation["bpm"]
            samples = []
            for i in range(count):
                t = (frame + i) / rate
                position = t % period
                pattern = self.simulation["pattern"]
                amplitude = 0 if pattern == "silence" else 0.22 if pattern == "sustain" else 0.28 * math.exp(-position * 9)
                if pattern == "repeated" and position > period * 0.8:
                    amplitude = 0
                cents = self.simulation["cents"]
                if pattern == "bend":
                    cents += min(100, position / max(0.1, period) * 130)
                elif pattern == "vibrato":
                    cents += 20 * math.sin(2 * math.pi * 5 * t)
                phase_frequency = frequency * 2 ** ((cents - self.simulation["cents"]) / 1200)
                # Integrating frequency preserves phase during slides/bends.
                self.sim_phase = getattr(self, "sim_phase", 0) + 2 * math.pi * phase_frequency / rate
                samples.append(amplitude * (math.sin(self.sim_phase) + 0.15 * math.sin(2 * self.sim_phase)))
            self.process_audio(samples, rate, frame, frame, self.simulation["bpm"], True)
            self.sim_frame += count
            self.sim_next += count / rate
        self.publish()

    def detection_state(self):
        reading = dict(self.detector.latest)
        if time.monotonic() - self.last_audio > 0.5:
            reading.update(valid=False, noteActive=False, confidence=0, rms=0, events=[],chord={"identification":{}},stringDetection={"certain":False,"reason":"String uncertain"},display={})
        return reading

    def stream_state(self):
        self.stream_sequence += 1
        return {"type": "gtsDetection", "protocol": 1, "bootId": self.boot_id,
                "sequence": self.stream_sequence, "simulated": self.simulated,
                "detection": self.detection_state(), "checks": self.checks.state(),
                "setup": self.setup.state() if self.setup else None, "setupNotice": self.setup_notice,
                "setupVersion": self.setup_version,
                "instrumentCalibration":self.instrument_calibration.state() if self.instrument_calibration else None,"instrumentNotice":self.instrument_notice,
                "practice": self.practice.state() if self.practice else None,
                "events": list(self.pending_events[-16:]), "source": "simulated" if self.simulated else "live"}

    def publish(self):
        if not self.peer or self.socket is None:
            return
        now = time.monotonic()
        if not self.pending_events and now - self.last_stream < 1 / 60:
            return
        message = self.stream_state()
        raw = json.dumps(message, separators=(",", ":"), allow_nan=False).encode()
        if len(raw) > 16000:
            return
        try:
            self.socket.sendto(raw, self.peer)
            self.pending_events.clear()
            self.last_stream = now
        except (BlockingIOError, FileNotFoundError, ConnectionRefusedError):
            pass

    def housekeeping(self):
        self.repertoire.tick()
        self.backup.tick()
        if self.instrument_calibration and time.monotonic()-self.instrument_calibration.last_wall>2:
            self.cancel_instrument("Guitar input stopped; saved examples were kept. Start calibration again.")
        if self.practice:
            self.practice.tick()
            self.settle_practice()
        self.checks.tick()
        if self.setup and self.setup.stage in ("noise", "levels", "pitch", "timing") and time.monotonic() - self.setup.last_wall > 1.5:
            self.cancel_setup("I'm not receiving your guitar input. Check the connection and run setup again; your previous settings were kept.")
        if self.setup and self.setup.stage == "noise" and self.checks.noise_result is not None:
            self.setup.noise_finished(self.checks.noise_result)
            self.setup_version += 1
        if self.setup and self.setup.stage == "timing" and self.checks.result is not None:
            self.setup.timing_finished(self.checks.result)
            self.setup_version += 1
            self.saved_result = self.checks.result["id"]
        self.simulate_audio()
        if not self.input_stale and self.last_audio and time.monotonic() - self.last_audio > 0.5:
            self.input_stale = True
            self.stop_practice("The guitar input paused; completed notes were kept")
            self.cancel_setup("The guitar connection paused. Your previous settings were kept; check the connection and run setup again.")
            self.detector.reset()
            self.checks.gap()
            self.publish()
        result = self.checks.result
        if result and result["id"] != self.saved_result and time.monotonic()>=self.check_save_retry:
            profile = next((item for item in self.store["profiles"] if item["id"] == (result.get("profile") or self.store["active"])), None)
            if profile and not result["simulated"]:
                previous=profile["progress"]
                progress=json.loads(json.dumps(previous))
                sessions=progress.setdefault("sessions",[])
                if not any(item.get("id")==result["id"] for item in sessions):
                    sessions.append({**result,"type":"input-check","created":time.time()});progress["sessions"]=sessions[-500:]
                    totals=progress.setdefault("inputChecks",{"completed":0,"interrupted":0,"seconds":0,"attacks":0,"byKind":{}})
                    totals["completed" if result["completed"] else "interrupted"]+=1;totals["seconds"]+=result["duration"];totals["attacks"]+=result["attacks"]
                    skill=totals["byKind"].setdefault(result["kind"],{"attempts":0,"completed":0,"seconds":0,"bestInTargetPercent":0})
                    skill["attempts"]+=1;skill["completed"]+=int(result["completed"]);skill["seconds"]+=result["duration"]
                    if result["completed"]:skill["bestInTargetPercent"]=max(skill["bestInTargetPercent"],result["inTargetPercent"])
                profile["progress"]=progress
                try:save_json(self.profile_file,self.store)
                except OSError as error:
                    profile["progress"]=previous;self.check_save_error="Couldn't save input-check progress. Check the Pi's storage: "+str(error);self.check_save_retry=time.monotonic()+1
                    return
            self.saved_result=result["id"];self.check_save_error="";self.check_save_retry=0

    def state(self):
        self.snapshot_sequence += 1
        now = time.monotonic()
        live = self.last_audio > 0 and now - self.last_audio < 0.5
        wave = self.wave if live else []
        peak, rms = (self.peak, self.rms) if live else (0, 0)
        packs = self.pack_summary
        if packs is None:
            packs = []
            for folder in (Path(__file__).parent / "content", self.data / "packs"):
                if folder.exists():
                    for path in sorted(folder.glob("*.json"))[:64]:
                        try:
                            pack = validate_pack(json.loads(path.read_text(encoding="utf-8")))
                            packs.append({"id": pack["id"], "name": pack.get("name", pack["id"]), "exercises": len(pack["exercises"])})
                        except (ValueError, KeyError):
                            continue
            self.pack_summary = packs
        profiles = [{"id": profile["id"], "name": profile["name"], "settings": {k:v for k,v in profile["settings"].items() if k not in ("repertoireFingerings","learning","instrument","guitars")},
                     "savedChecks": len(profile.get("progress", {}).get("sessions", [])),
                     "inputCheckTotals": profile.get("progress", {}).get("inputChecks", {})} for profile in self.store["profiles"]]
        active = next((profile for profile in self.store["profiles"] if profile["id"] == self.store["active"]), None)
        recent = active.get("progress", {}).get("sessions", [])[-8:] if active else []
        return {"phase": 8, "version": "0.8.0", "bootId": self.boot_id, "snapshotSequence": self.snapshot_sequence, "appearance":self.appearance, "detection": self.detection_state(), "events": self.pending_events[-64:],
                "detectorConfig": self.detector.config, "checks": self.checks.state(),
                "setup": self.setup.state() if self.setup else None, "setupNotice": self.setup_notice,
                "setupVersion": self.setup_version,
                "instrumentCalibration":self.instrument_calibration.state() if self.instrument_calibration else None,"instrumentNotice":self.instrument_notice,
                "practice": self.practice.state(full=True) if self.practice else None,
                "practiceSaveError": self.practice_error,
                "inputCheckSaveError": self.check_save_error,
                "lab": self.lab_config(),
                "arcadeSettings": self.arcade_config(),
                "harmonySettings": self.harmony_config(),
                "rhythmSettings": self.rhythm_config(),
                "repertoireSettings": self.repertoire_config(),
                "listeningSettings": self.listening_config(),
                "studiesSettings": self.studies_config(),
                "setupOffer": not active["settings"].get("setup", {}).get("completed", False) and not active["settings"].get("setupSkipped", False) if active else not self.store.get("setupDismissed", False),
                "instrumentSaved":bool(self.guitar_model()), "instrumentSummary":instrument_module.summary(active["settings"].get("instrument")) if active else None, "diagnostics": self.detector.diagnostics(), "simulation": self.simulation, "profiles": profiles, "recentChecks": recent,
                "activeProfile": self.store["active"], "packs": packs,
                "guitarSetups":guitars_module.summary(active["settings"]) if active else [],"activeGuitar":active["settings"].get("activeGuitar","") if active else "",
                "audio": {"source": "simulated" if self.simulated else "Pi-MFX dry input",
                          "receiving": live, "sampleRate": self.rate, "frame": self.frame,
                          "timelineFrame": self.timeline, "bpm": self.bpm, "blocks": self.blocks,
                          "discontinuities": self.gaps, "staleBlocks": self.stale, "peak": peak, "rms": rms, "wave": wave,
                          "ageMs": round((now - self.last_audio) * 1000, 1) if self.last_audio else None},
                "uptimeSeconds": round(now - self.started, 1)}

    def command(self, command, payload):
        if not isinstance(command,str) or not isinstance(payload,dict):raise ValueError("Commands need a name and an object payload")
        if command=="appearance/settings":
            appearance=learning_module.appearance(payload,self.appearance);save_json(self.appearance_file,appearance);self.appearance=appearance
            return self.state()
        if "expectedProfile" in payload and payload["expectedProfile"]!=self.store["active"]:raise ValueError("The player changed while this request was waiting. Try again for the current player.")
        active_profile=next((p for p in self.store["profiles"] if p["id"]==self.store["active"]),None)
        if "expectedGuitar" in payload and payload["expectedGuitar"]!=(active_profile["settings"].get("activeGuitar") if active_profile else ""):
            raise ValueError("The guitar changed while this request was waiting. Try again for the selected guitar.")
        if command.startswith("instrument/"):return self.instrument_command(command,payload)
        if self.instrument_calibration and command not in ("state","hello"):
            raise ValueError("Finish or cancel guitar calibration first")
        if command.startswith("guitar/"):return self.guitar_command(command,payload)
        if command.startswith("studies/"):return self.studies_command(command,payload)
        if command.startswith("learning/"):return self.learning_command(command,payload)
        if command in ("practice/start","arcade/start","harmony/start","rhythm/start","repertoire/start","listening/start") and (self.setup or self.checks.active or self.checks.noise or self.practice and self.practice.active):raise ValueError("Finish the current training or setup before starting another session")
        if self.check_save_error and command in ("check/start","calibration/start","setup/start","profile/create","profile/select"):
            self.housekeeping()
            if self.check_save_error:raise ValueError(self.check_save_error)
        if command.startswith("listening/"):return self.listening_command(command,payload)
        if command.startswith("coach/"):return self.coach_command(command,payload)
        if command.startswith("backup/"):return self.backup_command(command,payload)
        if command.startswith("repertoire/"):return self.repertoire_command(command,payload)
        if command.startswith("rhythm/"):return self.rhythm_command(command,payload)
        if command.startswith("harmony/"):
            return self.harmony_command(command, payload)
        if command.startswith("arcade/"):
            return self.arcade_command(command, payload)
        if command.startswith(("lab/", "practice/")):
            return self.lab_command(command, payload)
        if self.practice and self.practice.active:
            if command in ("profile/create", "profile/select", "simulate"):
                self.stop_practice("Player or input source changed")
            elif command in ("detection/config", "calibration/start", "calibration/cancel", "check/start", "check/stop", "setup/start"):
                raise ValueError("Stop practice before changing detection or starting setup/input checks")
        if command.startswith("setup/"):
            return self.setup_command(command, payload)
        if self.setup:
            if command in ("profile/create", "profile/select", "simulate"):
                self.cancel_setup("Player or input source changed. Your previous settings were kept.")
            elif command in ("detection/config", "calibration/start", "calibration/cancel", "check/start", "check/stop"):
                raise ValueError("Finish or cancel guided setup before using the advanced controls")
        if command == "hello":
            return {"id": "pigts", "hostApi": 2, "dataSchema": 1, "version": "0.8.0"}
        if command == "state":
            self.receive_audio()
            self.housekeeping()
            return self.state()
        if command == "detection/config":
            self.configure(payload)
            return self.state()
        if command == "calibration/start":
            if not self.detector.context:
                raise ValueError("Build the native detector on the Pi before calibration")
            if self.simulated:
                raise ValueError("Use live input for calibration")
            self.checks.noise_start()
            return self.state()
        if command == "calibration/cancel":
            self.checks.noise = None
            return self.state()
        if command == "check/start":
            if not self.detector.context:
                raise ValueError("Build the native detector on the Pi before input checks")
            if not self.store["active"]:
                raise ValueError("Create/select a player first")
            if self.checks.active:
                raise ValueError("Stop the active check first")
            self.checks.start(payload, self.detector.config, self.simulated,self.store["active"])
            return self.state()
        if command == "check/stop":
            self.checks.cancel()
            self.housekeeping()
            return self.state()
        if command == "simulate":
            enabled = payload.get("enabled", self.simulated)
            if not isinstance(enabled, bool):
                raise ValueError("simulation enabled must be true/false")
            simulation = dict(self.simulation)
            for key, lower, upper in (("midi", 24, 96), ("cents", -100, 100), ("bpm", 30, 240)):
                if key in payload:
                    value = payload[key]
                    if type(value) not in (int, float) or not math.isfinite(value) or not lower <= value <= upper:
                        raise ValueError("invalid simulation " + key)
                    simulation[key] = value
            if "pattern" in payload:
                if payload["pattern"] not in ("silence", "sustain", "repeated", "bend", "vibrato"):
                    raise ValueError("invalid simulation pattern")
                simulation["pattern"] = payload["pattern"]
            self.checks.cancel("Input source changed")
            self.checks.noise = None
            self.simulated, self.simulation = enabled, simulation
            self.detector.reset()
            self.expected_frame = None
            self.pending_events.clear()
            self.sim_frame = 0
            self.last_transport_end = None
            self.sim_next = time.monotonic()
            return self.state()
        if command == "pack/install":
            pack = validate_pack(payload.get("pack"))
            folder = self.data / "packs"
            folder.mkdir(exist_ok=True)
            save_json(folder / (pack["id"] + ".json"), pack)
            self.pack_summary = None
            return self.state()
        if command in ("profile/create", "profile/select"):
            self.checks.cancel("Player changed")
            self.checks.noise = None
            self.housekeeping()
            if self.check_save_error:raise ValueError(self.check_save_error)
        previous_store=json.loads(json.dumps(self.store))
        if command == "profile/create":
            name = str(payload.get("name", "")).strip()[:64]
            if not name or len(self.store["profiles"]) >= 32:
                raise ValueError("enter a name; up to 32 profiles are supported")
            profile = {"id": uuid.uuid4().hex, "name": name, "settings": {"handedness": "right", "goal": "general"},
                       "progress": {"schema": 1, "sessions": [], "skills": {}}}
            self.store["profiles"].append(profile)
            self.store["active"] = profile["id"]
            guitars_module.ensure(profile["settings"])
        elif command in ("profile/select", "profile/update"):
            profile = next((item for item in self.store["profiles"] if item["id"] == payload.get("id")), None)
            if profile is None:
                raise ValueError("profile not found")
            if command == "profile/select":
                self.store["active"] = profile["id"]
            else:
                settings = payload.get("settings", {})
                if settings.get("handedness") in ("left", "right"):
                    profile["settings"]["handedness"] = settings["handedness"]
                if settings.get("goal") in ("general", "rock", "metal", "blues", "funk", "fingerstyle", "classical", "jazz"):
                    profile["settings"]["goal"] = settings["goal"]
        else:
            raise ValueError("unknown Pi-GTS command")
        try:save_json(self.profile_file,self.store)
        except Exception:self.store=previous_store;raise
        if command in ("profile/create", "profile/select"):
            self.detector.configure(detection_module.configuration(self.active_settings()))
            self.checks.result = None
            self.checks.noise_result = None
            self.pending_events.clear()
        return self.state()

    def run(self):
        pending=b"";stopping=[False]
        previous=signal.signal(signal.SIGTERM,lambda *_:stopping.__setitem__(0,True))
        try:
            os.set_blocking(sys.stdin.fileno(), False)
            with selectors.DefaultSelector() as poll:
                poll.register(sys.stdin, selectors.EVENT_READ)
                if self.socket is not None:poll.register(self.socket, selectors.EVENT_READ)
                while not stopping[0]:
                    self.housekeeping()
                    for key, _ in poll.select(0.005 if self.simulated else 0.05):
                        if key.fileobj is self.socket:
                            self.receive_audio()
                            continue
                        chunk = os.read(sys.stdin.fileno(), 65536)
                        if not chunk:
                            return
                        pending += chunk
                        if len(pending) > LIMIT:
                            raise ValueError("control request exceeds limit")
                        while b"\n" in pending:
                            line, pending = pending.split(b"\n", 1)
                            try:
                                request = json.loads(line)
                                result = self.command(request["command"], request.get("payload", {}))
                                response = {"ok": True, "result": result}
                            except Exception as exception:
                                response = {"ok": False, "error": str(exception)}
                            print(json.dumps(response, separators=(",", ":"), allow_nan=False), flush=True)
        finally:
            try:
                self.practice_save_retry=self.check_save_retry=0
                self.stop_practice("Pi-GTS stopped; completed notes were kept")
                self.checks.cancel("Pi-GTS stopped")
                self.housekeeping()
                if self.practice_error or self.check_save_error:print(self.practice_error or self.check_save_error,file=sys.stderr)
            finally:
                self.detector.close()
                if self.socket is not None:self.socket.close()
                signal.signal(signal.SIGTERM,previous)


if __name__ == "__main__":
    parser = argparse.ArgumentParser()
    parser.add_argument("--data", required=True, type=Path)
    parser.add_argument("--runtime", required=True, type=Path)
    arguments = parser.parse_args()
    Service(arguments.data, arguments.runtime).run()
