"""Original, bounded per-guitar examples and conservative timbre comparison.

No audio recordings are retained. String labels are supplied by the player;
neither those labels nor a distance score are calibrated probabilities.
"""
import math
import statistics
import time
import uuid


def vector(values, size):
    if not isinstance(values,(list,tuple)) or len(values)!=size or any(type(v) not in (int,float) or not math.isfinite(v) or v<0 for v in values):
        return None
    total=sum(values)
    return [v/total for v in values] if math.isfinite(total) and total>1e-9 else None


def distance(a,b):
    # Square-root spectra reduce domination by the strongest partial.
    return math.sqrt(sum((math.sqrt(x)-math.sqrt(y))**2 for x,y in zip(a,b)))


def compatible(model, tuning, reference):
    return bool(isinstance(model,dict) and model.get("schema")==1 and model.get("tuning")==tuning and abs(model.get("reference",0)-reference)<.01)


def valid(model):
    if not isinstance(model,dict) or model.get("schema")!=1:return False
    if not isinstance(model.get("tuning"),list) or not 1<=len(model["tuning"])<=12 or any(type(n) is not int or not 0<=n<=127 for n in model["tuning"]):return False
    if type(model.get("frets",24)) is not int or not 0<=model.get("frets",24)<=24:return False
    for key,lo,hi in (("reference",420,460),("margin",.12,2),("chordThreshold",.04,.12)):
        if type(model.get(key)) not in (int,float) or not math.isfinite(model[key]) or not lo<=model[key]<=hi:return False
    for key in ("trainingSessions","stringRounds","chordRounds"):
        if key in model and (type(model[key]) is not int or not 0<=model[key]<=1000000000):return False
    checks=model.get("checks",[])
    if not isinstance(checks,list) or len(checks)>128:return False
    for row in checks:
        if not isinstance(row,dict) or row.get("kind") not in ("string","chord"):return False
        if row["kind"]=="string":
            if type(row.get("string")) is not int or not 1<=row["string"]<=len(model["tuning"]) or type(row.get("midi")) is not int or not 0<=row["midi"]<=127 or vector(row.get("features"),8) is None:return False
        elif not isinstance(row.get("notes"),list) or not 1<=len(row["notes"])<=12 or any(type(n) is not int or not 12<=n<=95 for n in row["notes"]) or vector(row.get("features"),84) is None:return False
    rows=model.get("strings",[]); chords=model.get("chords",[])
    if not isinstance(rows,list) or len(rows)>1800 or not isinstance(chords,list) or len(chords)>256 or not rows and not chords:return False
    return all(isinstance(r,dict) and type(r.get("string")) is int and 1<=r["string"]<=len(model["tuning"]) and type(r.get("midi")) is int and 0<=r["midi"]<=127 and vector(r.get("features"),8) for r in rows) and all(isinstance(r,dict) and isinstance(r.get("notes"),list) and 1<=len(r["notes"])<=12 and all(type(n) is int and 12<=n<=95 for n in r["notes"]) and vector(r.get("features"),84) for r in chords)


def rank(model, features, midi, positions):
    features=vector(features,8)
    if features is None:return []
    scores=[]
    for position in positions:
        rows=[r for r in model.get("strings",[]) if r["string"]==position["string"] and abs(r["midi"]-midi)<=12]
        if not rows:continue
        # Compare nearby pitch examples; do not treat the song target as evidence.
        nearest=min(abs(r["midi"]-midi) for r in rows)
        rows=[r for r in rows if abs(r["midi"]-midi)<=nearest+1]
        distances=sorted(distance(features,r["features"]) for r in rows)
        score=statistics.mean(distances[:3])
        scores.append({**position,"distance":score})
    return sorted(scores,key=lambda r:r["distance"])


class StringTracker:
    def __init__(self):self._validated_model=None;self.reset()
    def reset(self):self.frame=None;self.key=None;self.count=0;self.latest={"certain":False,"reason":"String uncertain"}
    def update(self,model,reading):
        if not isinstance(model,dict):model=None
        positions=[p for p in reading.get("positions",[]) if not model or p["fret"]<=model.get("frets",24)];timbre=reading.get("timbre",{});frame=timbre.get("frame",0)
        if not model or not reading.get("valid") or reading.get("clipped") or not frame or timbre.get("midi")!=reading.get("midi") or reading["frame"]-frame>reading["sampleRate"]*.15:
            self.reset();return self.latest
        if frame==self.frame:return self.latest
        self.frame=frame
        if model is not self._validated_model:
            if not valid(model):self.reset();return self.latest
            self._validated_model=model
        scores=rank(model,timbre.get("harmonics"),reading["midi"],positions)
        complete=len(scores)==len(positions) and len(scores)>0
        margin=scores[1]["distance"]-scores[0]["distance"] if len(scores)>1 else 1
        threshold=model.get("margin",.12)
        strong=complete and scores[0]["distance"]<.30 and margin>=max(.12,threshold)
        key=(scores[0]["string"],scores[0]["fret"]) if strong else None
        self.count=self.count+1 if key and key==self.key else 1 if key else 0;self.key=key
        self.latest={"certain":bool(strong and self.count>=3),"reason":"String uncertain"}
        if self.latest["certain"]:self.latest.update(string=key[0],fret=key[1],reason="",tuning=model["tuning"])
        return self.latest


class Walkthrough:
    def __init__(self, profile, tuning, reference, frets, mode, chord_targets, gate=.0025, previous=None):
        self.id=uuid.uuid4().hex;self.profile=profile;self.tuning=tuning;self.reference=reference
        self.mode=mode;self.frets=frets;self.gate=gate;self.armed_frame=0;self.targets=[];self.index=0;self.examples=[];self.holdouts=[];self.collected=[]
        self.previous=previous if valid(previous) and compatible(previous,tuning,reference) else None
        self.round=self.previous.get("trainingSessions",1) if self.previous else 0
        self.string_round=(self.previous.get("stringRounds",1 if self.previous["strings"] else 0) if self.previous else 0)
        self.chord_round=(self.previous.get("chordRounds",1 if self.previous["chords"] else 0) if self.previous else 0)
        self.armed=False;self.last_attack=None;self.last_feature=None;self.last_wall=time.monotonic();self.notice="Play four separate attacks for each target. The guide advances automatically."
        self.last_frame=0;self.rate=48000;self.need_quiet=False;self.quiet_frames=0
        if mode in ("strings","both"):
            for i,note in enumerate(tuning):
                patterns=((0,5,12),(2,7,10),(3,9,15),(1,4,8,17),(6,11,14,19),(13,16,18,21,24))
                chosen=[f for f in patterns[self.string_round%len(patterns)] if f<=frets]
                for fret in chosen or [0]:
                    if fret<=frets and 12<=note+fret<=95:self.targets.append({"kind":"string","string":len(tuning)-i,"fret":fret,"midi":note+fret,"notes":[note+fret],"positions":[{"string":len(tuning)-i,"fret":fret}]})
        if mode in ("chords","both"):
            self.targets.extend({"kind":"chord",**t} for t in chord_targets[:4])
        self.result=None
    def state(self):
        return {"id":self.id,"profile":self.profile,"index":self.index,"total":len(self.targets),"target":self.targets[self.index] if self.index<len(self.targets) else None,
                "samples":len(self.collected),"armed":self.armed,"complete":self.index==len(self.targets),"notice":self.notice,"result":self.result,
                "countdown":max(0,math.ceil((self.armed_frame-self.last_frame)/self.rate)),"needsQuiet":self.need_quiet,"round":self.round+1}
    def arm(self,frame=0,rate=0):
        if self.index>=len(self.targets):raise ValueError("Calibration is ready to review")
        if self.armed:raise ValueError("Capture is already running")
        self.armed=True;self.rate=rate or 48000;self.armed_frame=frame+int(self.rate*2) if rate else frame;self.last_frame=frame;self.last_attack=None;self.last_feature=None;self.last_wall=time.monotonic()
        self.need_quiet=bool(rate);self.quiet_frames=0
        self.notice="Play four times, muting fully between attacks. The fourth example is reserved for checking."
    def pause(self):
        self.armed=False;self.last_attack=None;self.notice="Paused. Your captured attacks are kept; Resume continues this target."
    def feed(self,reading,raw,chord_module):
        self.last_wall=time.monotonic()
        if not self.armed or self.index>=len(self.targets):return
        target=self.targets[self.index];rate=reading["sampleRate"];frame=reading["frame"]
        delta=max(0,min(frame-self.last_frame,int(rate*.05)));self.last_frame=frame;self.rate=rate
        if frame<self.armed_frame:
            self.notice="Next target · get ready, then mute the strings.";return
        if self.need_quiet:
            self.quiet_frames=self.quiet_frames+delta if reading.get("rms",0)<self.gate else 0
            if self.quiet_frames<rate*.2:
                self.notice="Mute all strings briefly, then play the new target.";return
            self.need_quiet=False;self.last_attack=None;self.armed_frame=frame
            self.notice="Ready · play four separate attacks on this target."
        for event in reading.get("events",[]):
            if event["kind"]=="attack" and event["frame"]>=self.armed_frame:self.last_attack=event["frame"]
        if reading.get("clipped"):
            self.last_attack=None;self.notice="Input clipped. Lower input gain, mute, then play again.";return
        if self.last_attack is None or frame-self.last_attack<rate*.15 or reading.get("rms",0)<self.gate:return
        if target["kind"]=="string":
            if not reading.get("valid") or not reading.get("noteActive") or abs(reading.get("midiFloat",0)-target["midi"])>.25:
                self.notice="Pitch does not match yet. Check the named string and fret, and keep other strings quiet.";return
            if reading.get("timbre",{}).get("midi")!=target["midi"]:return
            feature=vector(reading.get("timbre",{}).get("harmonics"),8);at=reading.get("timbre",{}).get("frame",0)
        else:
            at=raw.chordFrame
            if at-self.last_attack<rate*raw.chordWindowMs/1000:return
            spectrum=list(raw.noteEnergy)
            identity=chord_module.identify(spectrum,self.reference,raw.chordWindowMs,threshold=.04)
            if not identity["resolved"] or set(identity["pitchClasses"])!={n%12 for n in target["notes"]}:
                self.notice="Chord tones do not match clearly yet. Check the shape, mute unused strings and strum again.";return
            feature=vector(spectrum,84)
        if feature is None or at<=0 or frame-at>rate*.15 or at==self.last_feature:return
        if self.collected and self.last_attack<=self.collected[-1]["attack"]:return
        self.collected.append({"attack":self.last_attack,"features":feature});self.last_feature=at
        self.notice=f"Captured {len(self.collected)} of 4. Mute, then play the same target again."
        if len(self.collected)==4:
            rows=[{**target,"features":r["features"]} for r in self.collected]
            self.examples.extend(rows[:3]);self.holdouts.append(rows[3]);self.index+=1;self.collected=[];self.last_attack=None;self.last_feature=None
            if self.index==len(self.targets):
                self.armed=False;self.result=self.build()[1];self.notice="Examples captured. Review the check results, then save."
            else:
                self.armed_frame=frame+int(rate*2);self.need_quiet=True;self.quiet_frames=0;self.notice="Next target · get ready, then mute the strings."
    def build(self):
        model={"schema":1,"created":int(time.time()),"tuning":self.tuning,"reference":self.reference,"frets":self.frets,"margin":.12,
               "strings":retain((self.previous or {}).get("strings",[])+[r for r in self.examples if r["kind"]=="string"],"string",1800),
               "chords":retain((self.previous or {}).get("chords",[])+[r for r in self.examples if r["kind"]=="chord"],"chord",256),
               "trainingSessions":min(1000000000,self.round+1)}
        model["stringRounds"]=min(1000000000,self.string_round+bool(any(r["kind"]=="string" for r in self.examples)))
        model["chordRounds"]=min(1000000000,self.chord_round+bool(any(r["kind"]=="chord" for r in self.examples)))
        model["checks"]=((self.previous or {}).get("checks",[])+self.holdouts)[-128:]
        checked=correct=uncertain=0;false_margins=[]
        for row in model["checks"]:
            if row["kind"]!="string":continue
            positions=[{"string":len(self.tuning)-i,"fret":row["midi"]-n} for i,n in enumerate(self.tuning) if 0<=row["midi"]-n<=self.frets]
            scores=rank(model,row["features"],row["midi"],positions);checked+=1
            if len(scores)!=len(positions):uncertain+=1;continue
            margin=scores[1]["distance"]-scores[0]["distance"] if len(scores)>1 else 1
            if scores[0]["string"]==row["string"]:correct+=1
            else:false_margins.append(margin)
        if false_margins:model["margin"]=max(.12,max(false_margins)+.04)
        if self.previous:model["margin"]=max(model["margin"],self.previous["margin"])
        # Measured chord examples set a bounded sensitivity, never invent tones.
        ratios=[]
        for row in model["chords"]:
            peak=max(row["features"])
            if peak:
                ratios.append(min(max(row["features"][n-12] for n in row["notes"] if n%12==pc and 12<=n<=95) for pc in {n%12 for n in row["notes"]})/peak)
        model["chordThreshold"]=max(.04,min(.12,statistics.median(ratios)*.7)) if ratios else .12
        chord_checked=chord_similar=0
        for row in model["checks"]:
            if row["kind"]!="chord":continue
            chord_checked+=1
            own=[distance(row["features"],r["features"]) for r in model["chords"] if set(r["notes"])==set(row["notes"])]
            other=[distance(row["features"],r["features"]) for r in model["chords"] if {n%12 for n in r["notes"]}!={n%12 for n in row["notes"]}]
            if own and statistics.median(own)<.30 and (not other or statistics.median(own)+.05<min(other)):chord_similar+=1
        return model,{"checked":checked,"closestCorrect":correct,"uncovered":uncertain,"chordExamples":len(model["chords"]),
                      "chordChecked":chord_checked,"chordSimilar":chord_similar,
                      "stringExamples":len(model["strings"]),"trainingSessions":model["trainingSessions"],
                      "note":"Recent held-out calibration examples, not a general accuracy percentage. String labels depend on playing the named string."}


def retain(rows,kind,limit):
    """Bounded diversity per labelled target; repeat training is unlimited."""
    groups={}
    for row in rows:
        key=(row["string"],row["midi"]) if kind=="string" else tuple(sorted(row["notes"]))
        group=groups.setdefault(key,[])
        if any(distance(row["features"],r["features"])<.005 for r in group):continue
        group.append(row)
        if len(group)>6:
            # Keep a central example and complementary variants, not arbitrary growth.
            center=min(group,key=lambda r:sum(distance(r["features"],other["features"]) for other in group))
            selected=[center]
            while len(selected)<6:
                selected.append(max((r for r in group if r not in selected),key=lambda r:min(distance(r["features"],s["features"]) for s in selected)))
            groups[key]=selected
    # Round-robin keeps coverage if the global chord pool reaches its ceiling.
    result=[]
    for index in range(6):
        for group in reversed(list(groups.values())):
            if index<len(group):result.append(group[index])
            if len(result)>=limit:return result
    return result


def summary(model):
    if not valid(model):return None
    return {"sessions":model.get("trainingSessions",1),"stringExamples":len(model["strings"]),"chordExamples":len(model["chords"]),
            "coverage":[{"string":s,"frets":sorted({r["midi"]-model["tuning"][-s] for r in model["strings"] if r["string"]==s})} for s in range(1,len(model["tuning"])+1)]}


class DisplayHold:
    """Keep accepted labels through decay. Never supplies evidence to grading."""
    def __init__(self):self.reset()
    def reset(self):
        self.attack=None;self.peak=0;self.level=0;self.fading=False;self.quiet=None;self.frame=0;self.rate=0
        self.note=None;self.string=None;self.chord=None
    def update(self,reading,gate):
        frame=reading.get("frame",0);rate=reading.get("sampleRate",0);attack=reading.get("onsetCount",0)
        if frame<self.frame or self.rate and rate!=self.rate:self.reset()
        if attack!=self.attack:
            self.reset();self.attack=attack
        elapsed=max(.001,min(.1,(frame-self.frame)/rate)) if rate else .01
        self.frame=frame;self.rate=rate
        rms=reading.get("rms",0)
        if reading.get("clipped"):
            self.note=self.string=self.chord=None
            return {"note":None,"string":None,"chord":None,"held":False,"fading":False}
        self.level+=(1-math.exp(-elapsed/.035))*(rms*rms-self.level)
        envelope=math.sqrt(max(0,self.level));self.peak=max(self.peak,envelope)
        if self.peak and envelope<self.peak*.55:self.fading=True
        elif envelope>=self.peak*.8:self.fading=False
        if rms<gate:
            if self.quiet is None:self.quiet=frame
            if rate and frame-self.quiet>=rate*.25:
                self.note=self.string=self.chord=None
                return {"note":None,"string":None,"chord":None,"held":False,"fading":False}
        else:self.quiet=None
        fading=self.fading
        if reading.get("valid"):
            # Do not turn a fading fundamental into its octave when a harmonic
            # temporarily dominates. Continuous bends/slides can still move.
            octave_jump=self.note and abs(reading.get("midiFloat",0)-self.note["midiFloat"])>=6
            if not self.note or not fading or not octave_jump:
                self.note={k:reading.get(k) for k in ("note","midi","midiFloat","confidence","frequency","cents")}
        if self.string and (not self.note or self.string.get("midi")!=self.note["midi"]):self.string=None
        string=reading.get("stringDetection",{})
        if string.get("certain") and self.note and reading.get("midi")==self.note["midi"] and (self.string is None or not fading):
            self.string={**string,"midi":self.note["midi"]}
        chord=reading.get("chord",{}).get("identification",{})
        if chord.get("tonesStable") and chord.get("resolved") and (self.chord is None or not fading):
            self.chord={**chord,"pitchClasses":list(chord["pitchClasses"])}
        held=bool((self.note and not reading.get("valid")) or (self.string and not string.get("certain")) or (self.chord and not chord.get("tonesStable")) or fading)
        return {"note":self.note,"string":self.string,"chord":self.chord,"held":held,"fading":fading}
