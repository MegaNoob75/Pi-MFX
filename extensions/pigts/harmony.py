"""Original harmony/technique curriculum, voicing search and shared audio grading."""
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import time


def component(name):
    spec = importlib.util.spec_from_file_location("harmony_" + name, Path(__file__).with_name(name + ".py"))
    module = importlib.util.module_from_spec(spec); spec.loader.exec_module(module)
    return module


music, practice, chords = component("music"), component("practice"), component("chords")
QUALITIES = {"major": ("Major", [0, 4, 7]), "minor": ("Minor", [0, 3, 7]), "power": ("Power", [0, 7]),
    "diminished": ("Diminished", [0, 3, 6]), "augmented": ("Augmented", [0, 4, 8]),
    "sus2": ("Sus2", [0, 2, 7]), "sus4": ("Sus4", [0, 5, 7]), "7": ("Dominant 7", [0, 4, 7, 10]),
    "maj7": ("Major 7", [0, 4, 7, 11]), "m7": ("Minor 7", [0, 3, 7, 10]),
    "m7b5": ("Half-diminished", [0, 3, 6, 10]), "dim7": ("Diminished 7", [0, 3, 6, 9]),
    "add9": ("Add9", [0, 2, 4, 7]), "9": ("Dominant 9", [0, 2, 4, 7, 10]),
    "maj9": ("Major 9", [0, 2, 4, 7, 11])}
FAMILIES = {
    "chordChanges": ("Chord changes", "Move through the progression. Verify individual pitches or choose estimated strummed-chord evidence."),
    "openChords": ("Open chord vocabulary", "Use voicings with open strings; mute omitted strings and check each suggested note."),
    "barreChords": ("Movable barre shapes", "Move E/A-family shapes. The diagram guides the barre; audio does not prove finger pressure."),
    "powerChords": ("Power chord shifts", "Connect roots and fifths while controlling unused-string noise."),
    "caged": ("CAGED connections", "Connect the five major C/A/G/E/D shapes in the selected key. Expand the range to see every shape."),
    "triads": ("Triads across string sets", "Locate major/minor/diminished triads and pick their notes cleanly."),
    "inversions": ("Voicings & inversions", "Find root, third and fifth in the bass. Individual-note verification checks pitches, not the physical string."),
    "arpeggios": ("Arpeggio sweep study", "Pick through the voicing. Sweep/alternate hand motion is guided and self-assessed."),
    "guideTones": ("Guide tones & shells", "Connect thirds and sevenths through ii–V–I. Listen for economical movement."),
    "voiceLeading": ("Voice-leading bridge", "Keep nearby voices as the harmony changes. Follow the suggested small movements."),
    "doubleStops": ("Double-stop harmony", "Work through paired voices in thirds or sixths. Verify separately or use estimated pitch-class evidence."),
    "buildChord": ("Build a chord", "Assemble the chord tones one at a time, then repeat the complete arpeggio."),
    "synchronization": ("Hand synchronization", "Match the 1–2–3–4 fretted sequence with clear note changes. Hand synchronization itself is guided."),
    "stringCrossing": ("Crossing & alternate picking", "Cross adjacent strings. Alternate strokes and muting are self-assessed."),
    "stringSkipping": ("String-skipping study", "Jump over strings in an original wide-pitch pattern. Audio verifies pitch, not which string was used."),
    "tremolo": ("Repeated-note tremolo", "Rearticulate one pitch evenly. Every scored repeat needs a fresh attack."),
    "crossPicking": ("Crosspicking pattern", "Loop a three-string arpeggio. Pick direction and economy are guided."),
    "fingerAlternation": ("Fingerstyle · alternation", "Alternate i/m on a melody string. Finger identity is self-assessed."),
    "alternatingBass": ("Fingerstyle · alternating bass", "Alternate thumb bass notes with a treble voice. Follow the P/i/m/a suggestions."),
    "fingerArpeggio": ("Fingerstyle · arpeggios", "Weave P–i–m–a through the chord with separate clear notes."),
    "melodyBass": ("Fingerstyle · melody & bass", "Connect a bass pulse with a moving top voice. This is a single-note preparation study."),
    "fingerTremolo": ("Fingerstyle · tremolo", "Practice P–a–m–i preparation as bass plus repeated treble attacks."),
    "legato": ("Hammer-ons & pull-offs", "Play the ascending/descending same-string pitch group. Changed pitches can score without a pick attack; hand technique is self-assessed."),
    "slides": ("Continuous slides", "Lock the start pitch, move smoothly to the target, and hold. Audio cannot distinguish a slide from another continuous pitch technique."),
    "trills": ("Two-note trills", "Alternate two fretted pitches. Keep both notes clear; picking versus hammer/pull motion is guided."),
    "bends": ("Bend intonation", "Lock the base, bend smoothly and hold within the target band. Reattacks restart the attempt."),
    "vibrato": ("Vibrato control", "Lock the centre, then make at least three controlled cycles above and below it. Watch width and centre bias."),
    "tapping": ("Tapping preparation", "Play the three-note reach pattern. Audio checks pitches; tapping fingers are self-assessed."),
    "harmonics": ("Natural harmonic pitches", "Touch at the suggested 12th/7th/5th fret and release. The detector checks pitch, not harmonic provenance."),
}
PATHWAYS = {"Harmony": ["openChords", "powerChords", "barreChords", "chordChanges", "caged", "triads", "inversions", "arpeggios", "guideTones", "voiceLeading", "doubleStops", "buildChord"],
    "Picking": ["synchronization", "stringCrossing", "stringSkipping", "crossPicking", "tremolo"],
    "Fingerstyle": ["fingerAlternation", "alternatingBass", "fingerArpeggio", "melodyBass", "fingerTremolo"],
    "Articulation": ["legato", "slides", "trills", "bends", "vibrato", "tapping", "harmonics"]}
DEFAULTS = {"family": "chordChanges", "quality": "major", "verification": "notes", "progression": "IviIVV",
    "position": "any", "inversion": 0, "mode": "wait", "repeats": 2, "duration": 120, "click": False,
    "bend": 1, "holdMs": 350, "vibratoWidth": 35, "timeout": 0, "doubleInterval":"thirds", "toleranceCents":35}
SHAPES = {"C": (0, [None, 3, 2, 0, 1, 0]), "A": (9, [None, 0, 2, 2, 2, 0]),
    "G": (7, [3, 2, 0, 0, 0, 3]), "E": (4, [0, 2, 2, 1, 0, 0]), "D": (2, [None, None, 0, 2, 3, 2])}


def settings(patch, previous=None):
    if not isinstance(patch, dict): raise ValueError("Choose harmony/technique settings")
    value = {**DEFAULTS, **{k: v for k, v in (previous or {}).items() if k in DEFAULTS}, **{k: v for k, v in patch.items() if k in DEFAULTS}}
    choices = {"family": FAMILIES, "quality": QUALITIES, "verification": ("notes", "strum"), "progression": ("IviIVV", "IIVV", "iiVI", "one"),
               "position": ("any", "low", "middle", "high"), "mode": ("wait", "timed"), "doubleInterval":("thirds","sixths")}
    for key, allowed in choices.items():
        if not isinstance(value[key], str) or value[key] not in allowed: raise ValueError("Invalid " + key)
    for key, lo, hi in (("inversion", 0, 2), ("repeats", 1, 8), ("duration", 0, 1800), ("bend", 1, 2),
                        ("holdMs", 100, 1200), ("vibratoWidth", 15, 75), ("timeout", 0, 15), ("toleranceCents",5,75)):
        music.integer(value[key], lo, hi, key)
    if type(value["click"]) is not bool: raise ValueError("Click must be on or off")
    return value


def catalog():
    return {"defaults": DEFAULTS, "qualities": [{"id": k, "name": v[0], "intervals": v[1]} for k, v in QUALITIES.items()],
            "pathways": PATHWAYS, "families": [{"id": k, "name": v[0], "instructions": v[1]} for k, v in FAMILIES.items()]}


def voicing(config, root, quality, position="any", bass=None, previous=None, size=None, require_open=False):
    offsets = QUALITIES[quality][1]
    pcs = {(root + offset) % 12 for offset in offsets}
    strings = config["strings"] or list(range(len(config["courses"])))
    if position != "any":
        start = {"low": 0, "middle": max(0, (len(strings)-3)//2), "high": max(0, len(strings)-3)}[position]
        strings = strings[start:start+3]
    max_notes = size or min(6, len(strings))
    winners = []
    for start in range(config["fromFret"], config["toFret"]+1):
        end = min(config["toFret"], start+4)
        beam = [(0, [], set())]
        for string in strings:
            notes = [(fret, config["courses"][string][0]+config["capo"]+fret) for fret in range(start, end+1)
                     if (config["courses"][string][0]+config["capo"]+fret)%12 in pcs]
            next_beam = []
            for cost, cells, covered in beam:
                next_beam.append((cost+2, cells, covered))
                if len(cells) >= max_notes: continue
                for fret, midi in notes:
                    added = [{"string": string, "fret": fret, "midi": midi}]
                    covered_next = covered | {midi%12}
                    movement = min((abs(midi-p["midi"]) for p in previous), default=0) if previous else 0
                    next_beam.append((cost + fret*.04 + movement*.15 - (3 if midi%12 not in covered else 0), cells+added, covered_next))
            beam = sorted(next_beam, key=lambda item: item[0])[:192]
        for cost, cells, covered in beam:
            if not pcs.issubset(covered) or len(cells)<len(pcs): continue
            if bass is not None and min(c["midi"] for c in cells)%12 != bass: continue
            if require_open and not any(c["fret"]==0 for c in cells): continue
            if size and len(cells)!=size: continue
            winners.append((cost + len(cells)*.2, cells))
    if not winners: raise ValueError("This voicing doesn't fit. Expand the neck/string range, use another string set or choose a simpler chord.")
    return min(winners, key=lambda item: item[0])[1]


def caged(config, root):
    if config["courses"] != [[40], [45], [50], [55], [59], [64]]:
        raise ValueError("CAGED shape diagrams require standard 6-string tuning. Other tunings use the general voicing trainer.")
    result=[]
    for name, (source, shape) in SHAPES.items():
        offset=(root-source-config["capo"])%12
        for octave in (0, 12):
            cells=[{"string": i, "fret": fret+offset+octave, "midi": config["courses"][i][0]+config["capo"]+fret+offset+octave} for i,fret in enumerate(shape) if fret is not None]
            if all(config["fromFret"]<=cell["fret"]<=config["toFret"] and (not config["strings"] or cell["string"] in config["strings"]) for cell in cells):
                result.append((name+" shape",cells)); break
    if not result: raise ValueError("Expand the range to include a complete CAGED shape")
    return result


def plan(config, options, seed=0):
    options=settings(options); family=options["family"]
    config=music.settings({"family": "formula", "mode": options["mode"], "rounds": 1, "duration": options["duration"], "click": options["click"], "ladder": False,"toleranceCents":options["toleranceCents"]}, config)
    board=music.positions(config); steps=[]; units=[]; voice_cache={}
    def cached_voice(root,quality,position="any",bass=None,previous=None,size=None,require_open=False):
        key=(root,quality,position,bass,tuple(c["midi"] for c in previous) if previous else None,size,require_open)
        if key not in voice_cache: voice_cache[key]=voicing(config,root,quality,position,bass,previous,size,require_open)
        return voice_cache[key]
    def note(cell, prompt, **extra):
        midi=cell["midi"]
        paired=[midi+pitch-config["courses"][cell["string"]][0] for pitch in config["courses"][cell["string"]]]
        steps.append({"index":len(steps),"midi":midi,"accepts":sorted(set(paired)),"pitchClass":False,"note":music.note_name(midi),"prompt":prompt,
            "position":{"string":cell["string"],"fret":cell["fret"]},"finger":None,"root":config["root"],"targetKind":"note",**extra})
    def unit(name,cells,quality,root,forced_notes=False):
        uid=str(len(units)); units.append({"name":name,"cells":cells,"quality":quality,"root":root})
        chord = options["verification"]=="strum" and not forced_notes
        length=1 if chord else len(cells)
        for i,cell in enumerate(cells[:1] if chord else cells):
            note(cell, ("Strum "+name if chord else f"{name} · note {i+1}/{len(cells)} · {music.note_name(cell['midi'])}"),
                 targetKind="chord" if chord else "note", chord=name, positions=cells, unit=uid, unitSize=length, endsVoicing=i==length-1,
                 chordNotes=sorted({c["midi"] for c in cells}))
    harmonic=set(PATHWAYS["Harmony"])
    if family in harmonic:
        root=config["root"]; quality="power" if family=="powerChords" else options["quality"]
        if family=="caged":
            if quality!="major": raise ValueError("The five CAGED templates are major shapes; use Triads or Inversions for other qualities.")
            for _ in range(options["repeats"]):
                for name,cells in caged(config,root): unit(music.NAMES[root]+" · "+name,cells,"major",root)
        else:
            progression={"IviIVV":[(0,"major"),(9,"minor"),(5,"major"),(7,"major")],"IIVV":[(0,"major"),(5,"major"),(7,"major")],
                         "iiVI":[(2,"m7"),(7,"7"),(0,"maj7")],"one":[(0,quality)]}[options["progression"]]
            if family in ("guideTones","voiceLeading"): progression=[(2,"m7"),(7,"7"),(0,"maj7")]
            if family in ("triads","inversions","buildChord"): progression=[(0,quality)]
            previous=None
            for repeat in range(options["repeats"]):
                for offset,progression_quality in progression:
                    chord_root=(root+offset)%12
                    q=quality if family in ("powerChords","triads","inversions","buildChord","doubleStops") else progression_quality
                    if family=="barreChords":
                        if q not in ("major","minor","power","7","maj7","m7"): raise ValueError("Movable E/A shapes support major, minor, power, 7, maj7 and m7. Use voicings for other extensions.")
                        if config["courses"] != [[40],[45],[50],[55],[59],[64]]: raise ValueError("E/A barre templates use standard 6-string tuning; use general voicings for other tunings.")
                        templates={"major":[0,2,2,1,0,0],"minor":[0,2,2,0,0,0],"power":[0,2,2,None,None,None],"7":[0,2,0,1,0,0],"maj7":[0,2,1,1,0,0],"m7":[0,2,0,0,0,0]}
                        a_templates={"major":[None,0,2,2,2,0],"minor":[None,0,2,2,1,0],"power":[None,0,2,2,None,None],"7":[None,0,2,0,2,0],"maj7":[None,0,2,1,2,0],"m7":[None,0,2,0,1,0]}
                        cells=None
                        choices=[(templates,4),(a_templates,9)] if repeat%2==0 else [(a_templates,9),(templates,4)]
                        for shapes,base in choices:
                            fret=(chord_root-base-config["capo"])%12 or 12
                            candidate=[{"string":i,"fret":f+fret,"midi":config["courses"][i][0]+config["capo"]+f+fret} for i,f in enumerate(shapes[q]) if f is not None]
                            if all(config["fromFret"]<=c["fret"]<=config["toFret"] and (not config["strings"] or c["string"] in config["strings"]) for c in candidate): cells=candidate; break
                        if cells is None: raise ValueError("Expand the neck/string range for this complete E/A barre shape")
                    else:
                        offsets=QUALITIES[q][1]
                        if family=="triads" and len(offsets)!=3: raise ValueError("Choose a three-tone chord quality for triads")
                        bass_tones=[0,next((v for v in (3,4,2,5,7) if v in offsets),0),next((v for v in (7,6,8) if v in offsets),offsets[-1])]
                        bass=(chord_root+bass_tones[(options["inversion"]+repeat)%3])%12 if family=="inversions" else None
                        if family in ("guideTones","doubleStops"):
                            # A two-voice search uses a temporary custom interval definition, without changing the public catalogue.
                            wanted=([3,10] if q=="m7" else [4,10] if q=="7" else [4,11]) if family=="guideTones" else [0,(8 if q=="minor" else 9) if options["doubleInterval"]=="sixths" else QUALITIES[q][1][1]]
                            pairs=[(a,b) for a in board for b in board if a["string"]!=b["string"] and a["midi"]%12==(chord_root+wanted[0])%12 and b["midi"]%12==(chord_root+wanted[1])%12 and abs(a["fret"]-b["fret"])<=4]
                            if not pairs: raise ValueError("Expand the range to include both guide/double-stop voices")
                            cells=list(min(pairs,key=lambda pair:sum(min((abs(c["midi"]-p["midi"]) for p in (previous or [])),default=c["fret"]) for c in pair)))
                        else:
                            cells=cached_voice(chord_root,q,options["position"],bass,previous,size=3 if family=="triads" else min(3,len(QUALITIES[q][1])+1) if family=="powerChords" else None,require_open=family=="openChords")
                    name=music.NAMES[chord_root]+" "+QUALITIES[q][0]
                    if family=="guideTones": name+=" · guide-tone shell"
                    elif family=="doubleStops": name=music.NAMES[chord_root]+" · "+options["doubleInterval"]+" dyad"
                    elif min(c["midi"] for c in cells)%12!=chord_root: name+=" / "+music.NAMES[min(c["midi"] for c in cells)%12]
                    unit(name,cells,q,chord_root,forced_notes=family in ("arpeggios","guideTones","voiceLeading","buildChord"))
                    previous=cells
    else:
        selected=config["strings"] or list(range(len(config["courses"])))
        fretted=[cell for cell in board if cell["fret"]>=1]
        if not fretted: raise ValueError("Include fretted notes for this technique pathway")
        for repeat in range(options["repeats"]):
            if family in ("bends","slides","vibrato"):
                roots=[cell for cell in fretted if cell["midi"]%12==config["root"] and len(set(cell["pitches"]))==1]
                if not roots: raise ValueError("Include a fretted root on a single-pitch course")
                for cell in roots[:4]:
                    amount=options["bend"] if family=="bends" else 2 if family=="slides" else 0
                    if family=="slides" and cell["fret"]+amount>config["toFret"]: continue
                    target={**cell,"midi":cell["midi"]+amount}
                    note(target,f"{music.note_name(cell['midi'])} → {music.note_name(target['midi'])}" if amount else "Centre on "+cell["note"]+", then make three controlled vibrato cycles",targetKind="vibrato" if family=="vibrato" else "trajectory",base=cell["midi"],amount=amount)
            elif family=="harmonics":
                for string in selected:
                    for touch,offset in ((12,12),(7,19),(5,24)):
                        if config["fromFret"]<=touch<=config["toFret"]:
                            cell={"string":string,"fret":touch,"midi":config["courses"][string][0]+config["capo"]+offset}
                            note(cell,f"Touch harmonic at fret {touch} · listen for {music.note_name(cell['midi'])}")
            elif family in ("legato","trills","tapping","synchronization"):
                first=max(1,config["fromFret"])
                pattern={"legato":[0,2,3,2,0],"trills":[0,2]*6,"tapping":[0,3,7,3,0],"synchronization":[0,1,2,3]}[family]
                for string in selected:
                    for offset in pattern:
                        cell=next((c for c in board if c["string"]==string and c["fret"]==first+offset),None)
                        if cell is None: raise ValueError("This reach pattern needs more frets in the selected window")
                        note(cell,f"{FAMILIES[family][0]} · string {len(config['courses'])-string}, fret {cell['fret']} · {cell['note']}")
            else:
                if len(selected)<2 and family not in ("fingerAlternation","tremolo"): raise ValueError("Include at least two strings for this pattern")
                base=max(1,config["fromFret"])
                cells=[next(c for c in board if c["string"]==s and c["fret"]==base) for s in selected]
                if family in ("alternatingBass","fingerArpeggio","melodyBass","fingerTremolo","crossPicking"):
                    cells=sorted(cached_voice(config["root"],options["quality"],size=3 if family=="crossPicking" else None),key=lambda c:c["string"])
                if family=="stringSkipping" and len(cells)<3: raise ValueError("String skipping needs three or more selected strings")
                order={"tremolo":[0]*12,"fingerAlternation":[len(cells)-1]*8,"stringCrossing":list(range(len(cells)))+list(range(len(cells)-2,-1,-1)),
                       "stringSkipping":list(range(0,len(cells),2))+list(range(1,len(cells),2)),"crossPicking":[0,1,min(2,len(cells)-1),1]*3,
                       "alternatingBass":[0,len(cells)-1,1,len(cells)-1]*3,"fingerArpeggio":[0,max(0,len(cells)-3),max(0,len(cells)-2),len(cells)-1]*3,
                       "melodyBass":[0,len(cells)-2,1,len(cells)-1]*3,"fingerTremolo":[0,len(cells)-1,len(cells)-1,len(cells)-1]*3}[family]
                for i,index in enumerate(order):
                    cell=cells[index]
                    if family=="melodyBass":
                        shifted=next((c for c in board if c["string"]==cell["string"] and c["fret"]==cell["fret"]+(2 if i%4==3 else 0)),None)
                        if shifted is None: raise ValueError("Include three frets for the moving melody")
                        cell=shifted
                    fingers="Pami" if family=="fingerTremolo" else "Pima" if family=="fingerArpeggio" else "im" if family=="fingerAlternation" else "Pi"
                    note(cell,f"{music.note_name(cell['midi'])} · suggested {fingers[i%len(fingers)] if family in PATHWAYS['Fingerstyle'] else 'down/up picking'} · string {len(config['courses'])-cell['string']}, fret {cell['fret']}")
    if not steps or len(steps)>256: raise ValueError("Choose a wider playable range or fewer repeats (up to 256 targets)")
    if any(s["targetKind"]!="note" for s in steps): config["mode"]="wait"
    config["family"]="formula"
    meaningful={"rules":1,"music":music.signature(config),"options":options}
    return {"id":hashlib.sha256(json.dumps(meaningful,sort_keys=True).encode()).hexdigest()[:20],"title":FAMILIES[family][0],"instructions":FAMILIES[family][1],
            "settings":config,"harmony":options,"steps":steps,"voicings":units,"rootName":music.NAMES[config["root"]],"scaleName":"Harmony / technique","seed":seed,"positionVerification":"pitch-only"}


class Session(practice.Session):
    def __init__(self,lesson,profile,simulated,detector_config):
        super().__init__(lesson,profile,simulated,detector_config)
        self.options=lesson["harmony"]; self.family=self.options["family"]
        self.input_gate=.0025
        self.stage="base"; self.cents=None; self.cycles=0; self.hold=0
        self.deadline=None; self.gate_since=None; self.base_since=None; self.last_pitch=None; self.travel=0
        self.vibrato_start=None; self.vibrato_sum=0; self.vibrato_count=0; self.last_side=0
        self.completed_voicings=0; self.units_hit={}; self.last_correct=0; self.last_custom=False
        self.chord_check=None

    def _clear_attempt(self,frame):
        super()._clear_attempt(frame)
        self.deadline=self.gate_since=self.base_since=self.last_pitch=self.vibrato_start=None
        self.stage="base"; self.cycles=0; self.hold=0; self.travel=0; self.last_side=0; self.vibrato_sum=0; self.vibrato_count=0; self.cents=None
        self.chord_check=None

    def _advance(self,frame):
        target=self.target()
        if self.correct>self.last_correct:
            self.last_correct=self.correct
            if "unit" in target:
                self.units_hit[target["unit"]]=self.units_hit.get(target["unit"],0)+1
                if target["endsVoicing"] and self.units_hit[target["unit"]]==target["unitSize"]: self.completed_voicings+=1
        super()._advance(frame)

    def feed(self,reading,frame,count,rate,timeline,bpm,playing,gate):
        if not self.active: return
        self.input_gate=gate
        target=self.target(); kind=target["targetKind"]
        if kind=="note":
            super().feed(reading,frame,count,rate,timeline,bpm,playing,gate)
        else:
            self.last_wall=time.monotonic(); self.rate=rate; self.frame=frame+count
            if self.origin is None: self.origin=frame; self._clear_attempt(frame)
            self.elapsed=(self.frame-self.origin)/rate
            for event in reading.get("events",[]):
                if event["kind"]=="attack" and event["frame"]>=self.entered:
                    if kind!="chord" or self.pending_attack is None:self.pending_attack=event
                    self.attacks+=1
                    if kind!="chord" and self.stage!="base": self._clear_attempt(frame); self._feedback("Reattack — lock the start pitch again","neutral")
            signal=reading.get("rms",0)>=gate and not reading.get("clipped")
            if signal: self.active_frames+=count
            if kind=="chord": self.chord_gate(reading,frame,signal)
            else: self.pitch_gate(reading,frame,signal)
        if not self.active: return
        if self.options["timeout"] and self.mode=="wait":
            if self.deadline is None: self.deadline=self.frame+self.rate*self.options["timeout"]
            if self.frame>=self.deadline:
                if self.slot_uncertain: self.ungraded+=1; self._feedback("Unclear input — this target is neutral","neutral")
                else: self.missed+=1; self.streak=0; self._feedback("Target passed — continue","miss")
                self._advance(self.frame)

    def chord_gate(self,reading,frame,signal):
        target=self.target(); chroma=reading.get("chord",{}).get("chroma",[])
        self.chord_check=chords.verify({},target["chordNotes"])
        usable=signal and len(chroma)==12 and all(isinstance(n,(int,float)) and math.isfinite(n) and 0<=n<=1 for n in chroma)
        if not usable:
            self.gate_since=None
            if reading.get("rms",0)>=self.input_gate or reading.get("clipped"): self.slot_uncertain=True
            return
        self.slot_uncertain=True  # Inconclusive spectra are never a confident wrong voicing.
        identity=reading.get("chord",{}).get("identification") or {}
        self.chord_check=chords.verify(identity,target["chordNotes"])
        matches=self.chord_check["match"]
        settled=self.pending_attack is not None and self.frame-self.pending_attack["frame"]>=self.rate*.25
        spectral=reading.get("chord",{})
        start=spectral.get("frame",0)-spectral.get("windowMs",0)*self.rate/1000
        fresh=self.pending_attack is not None and spectral.get("windowMs",0)>0 and spectral.get("frame",0)<=self.frame and start>=max(self.entered,self.pending_attack["frame"])
        matches=matches and fresh
        if not fresh:self.chord_check.update(status="listening",match=False,reason="Waiting for fresh chord audio for this target")
        self.stage="Checking target chord"; self.hold=0
        if matches and settled:
            if self.gate_since is None: self.gate_since=frame
            self.hold=min(1,(self.frame-self.gate_since)/self.rate/.10)
            self.stage="Target matches · hold briefly"
            if self.hold>=1: self.custom_hit("Correct chord · target tones matched")
        else:
            self.gate_since=None
            missing=" · ".join(music.NAMES[pc] for pc in self.chord_check["missing"])
            extra=" · ".join(music.NAMES[pc] for pc in self.chord_check["extra"])
            notice=(f"Not matched yet.{(' Need '+missing+'.') if missing else ''}{(' Other tones: '+extra+'.') if extra else ''} Adjust and strum again."
                    if self.chord_check["status"]=="different" else
                    "Listening for the target chord · strum together and let it ring")
            if settled and self.feedback!=notice: self._feedback(notice,"neutral")

    def pitch_gate(self,reading,frame,signal):
        target=self.target()
        valid=signal and reading.get("valid") and reading.get("noteActive")
        if not valid:
            if reading.get("rms",0)>=self.input_gate or reading.get("clipped"): self.slot_uncertain=True
            self.base_since=self.gate_since=self.last_pitch=None; self.stage="base"; self.travel=0; self.cycles=0; self.vibrato_start=None
            return
        observed=reading["midiFloat"]; base=target["base"]; self.cents=(observed-target["midi"])*100
        if self.stage=="base":
            if abs(observed-base)*100<=self.config["toleranceCents"]:
                if self.base_since is None: self.base_since=frame
                if self.frame-self.base_since>=self.rate*.15:
                    self.stage="vibrato" if target["targetKind"]=="vibrato" else "move"; self.last_pitch=observed
                    self.vibrato_start=frame; self.vibrato_sum=0; self.vibrato_count=0; self.last_side=0
                    self._feedback("Centre locked — make three controlled cycles" if self.stage=="vibrato" else "Start locked — move smoothly to the target","ready")
            else: self.base_since=None
            return
        if self.stage=="vibrato":
            cents=(observed-base)*100; width=self.options["vibratoWidth"]
            if abs(cents)>width*2:
                self.stage="base"; self.base_since=None; self.cycles=0; self._feedback("Centre drifted — lock the starting pitch again","neutral"); return
            self.vibrato_sum+=cents; self.vibrato_count+=1
            side=1 if cents>=width*.5 else -1 if cents<=-width*.5 else 0
            if side and side!=self.last_side:
                if self.last_side: self.cycles+=.5
                self.last_side=side
            if self.cycles>=3 and self.frame-self.vibrato_start>=self.rate*1.5 and abs(self.vibrato_sum/max(1,self.vibrato_count))<=width*.5:
                self.custom_hit("Controlled cycles with a stable centre")
            return
        delta=observed-self.last_pitch if self.last_pitch is not None else 0
        if abs(delta)>.7:
            self.stage="base"; self.base_since=self.gate_since=None; self.travel=0; self._feedback("Pitch jumped — begin again with a smooth movement","neutral"); return
        self.last_pitch=observed; self.travel+=max(0,delta)
        if abs(self.cents)<=self.config["toleranceCents"] and self.travel>=target["amount"]*.5:
            if self.gate_since is None: self.gate_since=frame
            self.hold=min(1,(self.frame-self.gate_since)/self.rate/(self.options["holdMs"]/1000))
            if self.hold>=1: self.custom_hit("Target pitch held")
        else: self.gate_since=None; self.hold=0

    def custom_hit(self,message):
        target=self.target(); self.correct+=1; self.streak+=1; self.best_streak=max(self.best_streak,self.streak)
        if target["targetKind"]!="chord": self.by_note.setdefault(str(target["midi"]),{"correct":0,"wrong":0,"missed":0})["correct"]+=1
        self._feedback(message,"hit"); self._advance(self.frame)

    def finish(self,completed,reason=""):
        if not self.active: return
        super().finish(completed,reason)
        self.result.update(type="harmony",family=self.family,harmonySettings=self.options,verifiedVoicings=self.completed_voicings,
            changesPerMinute=round(max(0,self.completed_voicings-1)*60/max(1,self.elapsed),1),
            verification="estimated pitch classes" if self.options["verification"]=="strum" and any(s["targetKind"]=="chord" for s in self.plan["steps"]) else "individual pitches / pitch trajectory",
            handTechnique="guided/self-assessed",review=None)

    def state(self,full=False):
        value=super().state(full); target=self.target()
        if target:
            value["target"].update({key:target[key] for key in ("targetKind","positions","chord","base","amount") if key in target})
        value.update(kind="harmony",harmony={"family":self.family,"verification":self.options["verification"],"stage":self.stage,
            "cents":self.cents,"cycles":self.cycles,"hold":self.hold,"voicings":self.completed_voicings,"chordCheck":self.chord_check})
        if self.result: value["result"].update({k:self.result[k] for k in ("verifiedVoicings","changesPerMinute","verification","handTechnique","review")})
        return value


def record(progress,result):
    practice.record(progress,result,namespace="harmony")
