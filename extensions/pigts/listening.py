"""Original ear-training and constrained improvisation exercises, on host frames."""
import hashlib
import importlib.util
import json
import math
from pathlib import Path
import random
import time


def component(name):
    spec=importlib.util.spec_from_file_location("listening_"+name,Path(__file__).with_name(name+".py"));m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m);return m


music=component("music");practice=component("practice");rhythm=component("rhythm")
FAMILIES={"pitch":"Pitch matching","interval":"Interval detective","chord":"Chord quality by ear","degree":"Scale-degree listening","progression":"Progression roots by ear",
    "echo":"Call and response","transcription":"Short phrase transcription","missing":"Missing note detective","motif":"Motif development","space":"Phrasing and space",
    "restricted":"Three-note improvisation","chordTones":"Chord-tone journey","guideTones":"Guide-tone lines","application":"Phrase over changes"}
JAMS={"motif","space","restricted","chordTones","guideTones","application"}
DEFAULTS={"family":"pitch","bpm":80,"length":3,"bars":8,"difficulty":"beginner","click":True,"showTones":True}
INTERVALS={"unison":0,"minor second":1,"major second":2,"minor third":3,"major third":4,"perfect fourth":5,"tritone":6,"perfect fifth":7,"minor sixth":8,"major sixth":9,"minor seventh":10,"major seventh":11,"octave":12}
QUALITIES={"major":[0,4,7],"minor":[0,3,7],"diminished":[0,3,6],"dominant seventh":[0,4,7,10]}


def settings(patch,previous=None):
    if not isinstance(patch,dict):raise ValueError("Choose listening settings")
    value={**DEFAULTS,**{k:v for k,v in (previous or {}).items() if k in DEFAULTS},**{k:v for k,v in patch.items() if k in DEFAULTS}}
    if value["family"] not in FAMILIES or value["difficulty"] not in ("beginner","intermediate","advanced"):raise ValueError("Choose a listening exercise and level")
    for k,lo,hi in (("bpm",30,160),("length",2,8),("bars",4,16)):music.integer(value[k],lo,hi,k)
    for k in ("click","showTones"):
        if type(value[k]) is not bool:raise ValueError("Invalid listening "+k)
    return value


def plan(config,options,seed=0):
    options=settings(options);family=options["family"];rng=random.Random(seed)
    config=music.settings({"mode":"wait","rounds":1,"duration":0,"ladder":False,"click":False,"family":"formula","bpm":options["bpm"]},config)
    board=music.positions(config);pitches=sorted({p for c in board for p in c["pitches"] if 30<=440*2**((p-69)/12)<=2000});scale=music.intervals(config)
    roots=[n for n in pitches if n%12==config["root"] and all(n+d in pitches for d in range(13))]
    if not pitches:raise ValueError("Choose a visible fret/string range within 30–2000 Hz")
    if family!="pitch" and not roots:raise ValueError("Include a chromatic octave from the Lab root in the visible fret/string range")
    root=rng.choice(roots) if roots else pitches[0];choices=[];answer=None;model=[];targets=[];progression=[]
    if family=="pitch":model=[rng.choice(pitches)];targets=list(model)
    elif family=="interval":
        choices=list(INTERVALS) if options["difficulty"]!="beginner" else ["minor third","major third","perfect fourth","perfect fifth","octave"]
        answer=rng.choice(choices);model=[root,root+INTERVALS[answer]];targets=[model[-1]]
    elif family=="chord":
        choices=list(QUALITIES)[:2 if options["difficulty"]=="beginner" else 4];answer=rng.choice(choices);model=[root+x for x in QUALITIES[answer]];targets=list(model)
    elif family=="degree":choices=[str(i+1) for i in range(len(scale))];answer=rng.choice(choices);model=[root,root+scale[int(answer)-1]];targets=[model[-1]]
    elif family=="progression":
        patterns={"I–IV–V–I":[0,5,7,0],"I–vi–IV–V":[0,9,5,7],"ii–V–I":[2,7,0]};choices=list(patterns);answer=rng.choice(choices);model=[root+x for x in patterns[answer]];targets=list(model)
    elif family in JAMS:
        progression=[{"root":(config["root"]+delta)%12,"pcs":[(config["root"]+delta+x)%12 for x in chord],"name":music.NAMES[(config["root"]+delta)%12]+name} for delta,chord,name in [(0,[0,4,7,11],"maj7"),(9,[0,3,7,10],"m7"),(5,[0,4,7,11],"maj7"),(7,[0,4,7,10],"7")]]
        model=[root,root+scale[min(2,len(scale)-1)],root+scale[min(4,len(scale)-1)]];targets=[root]
    else:
        model=[root+rng.choice(scale) for _ in range(options["length"])];targets=list(model)
        if family=="missing":
            missing=rng.randrange(1,len(model));targets=[model[missing]]
        else:missing=None
    steps=[]
    for i,n in enumerate(targets):
        cell=next(c for c in board if n in c["pitches"])
        steps.append({"index":i,"midi":n,"accepts":[n],"pitchClass":False,"note":music.note_name(n),"prompt":"Find the sound on your guitar","position":{"string":cell["string"],"fret":cell["fret"]},"finger":None,"root":config["root"]})
    if family in JAMS:steps[0]["accepts"]=pitches
    cues=[];listen_end=len(model)+1
    for i,n in enumerate(model):
        cues.append({"voice":1,"quarter":i,"frequency":440*2**((n-69)/12),"gain":.075,"seconds":.4})
    if family=="missing":
        # Full phrase followed by the same phrase with one silent cell.
        cues.extend({"voice":1,"quarter":len(model)+1+i,"frequency":440*2**((n-69)/12),"gain":.075,"seconds":.4} for i,n in enumerate(model) if i!=missing)
        listen_end=2*len(model)+2
    end=listen_end+.01;cycle=end
    if family in JAMS:
        listen_end=0;end=options["bars"]*4;cycle=16;cues=[]
        if options["click"]:cues.extend({"voice":0,"quarter":i,"frequency":1760 if i%4==0 else 1320,"gain":.08,"seconds":.025} for i in range(16))
        cues.extend({"voice":1,"quarter":i*4,"frequency":440*2**((36+c["root"]-69)/12),"gain":.07,"seconds":.4} for i,c in enumerate(progression))
    pulse=rhythm.settings({"family":"subdivisions","bpm":options["bpm"],"beats":4,"unit":4,"bars":4,"accompaniment":"none","click":"off","verification":"pitch"})
    key=hashlib.sha256(json.dumps([2,options,music.signature(config),seed],sort_keys=True).encode()).hexdigest()[:20]
    return {"id":key,"title":FAMILIES[family],"instructions":"Listen first. Name the sound where asked, then answer on your guitar. Hints make a run assisted.","settings":config,"steps":steps,"seed":seed,"rootName":music.NAMES[config["root"]],"scaleName":config["scale"],
        "listening":{"options":options,"model":model,"choices":choices,"answer":answer,"listenEnd":listen_end,"progression":progression,"scalePcs":[(config["root"]+i)%12 for i in scale],"missing":missing if family=="missing" else None},
        "rhythm":pulse,"guide":{"startQuarter":8,"endQuarter":8+end,"cycleQuarters":cycle,"cues":cues}}


class Clock:
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs);self.armed=False;self.ready=False;self.arm_wall=time.monotonic();self.phase="arming";self.quarter=-8;self.previous_timeline=None;self.clock_origin=None;self.first_origin=None
    def arm(self):
        if self.armed or not self.active:raise ValueError("This listening exercise is no longer waiting to arm")
        self.armed=True;self.arm_wall=time.monotonic()
    def sync(self,frame,count,rate,timeline,bpm,playing,meter):
        self.last_wall=time.monotonic();self.rate=rate;self.frame=frame+count
        if not self.armed:return False
        beat=rate*60/self.config["bpm"];lead=8*beat
        if not self.ready:
            if playing and abs(bpm-self.config["bpm"])<.01 and (not meter or meter==1028) and 0<=timeline<lead-rate*.2:
                self.clock_origin=frame+lead-timeline
                if self.first_origin is None:self.first_origin=self.clock_origin
                self.ready=True;self.previous_timeline=timeline+count
            elif time.monotonic()-self.arm_wall>5:self.finish(False,"The engine clock did not start; try again")
            return False
        if not playing or abs(bpm-self.config["bpm"])>.01 or meter and meter!=1028 or timeline!=self.previous_timeline:
            self.finish(False,"Transport changed; completed work was kept");return False
        self.previous_timeline=timeline+count;self.quarter=(self.frame-self.clock_origin)/beat
        self.count_in=max(0,math.ceil(-self.quarter))
        return self.quarter>=0
    def tick(self):
        if self.active and not self.ready and time.monotonic()-self.arm_wall>10:self.finish(False,"Listening clock preparation timed out")
        super().tick()
    def state(self,full=False):
        value=super().state(full);detail=self.plan["listening"]
        value.update(kind="listening",rhythm={"phase":self.phase,"quarter":self.quarter,"hideCursor":False,"silent":False},listening={"family":detail["options"]["family"],"phase":self.phase,"quarter":self.quarter,"choices":detail["choices"],"choice":getattr(self,"choice",None),"choiceWrong":getattr(self,"choice_wrong",0),"hints":self.hints,"reveal":bool(self.hints) or not self.active,"progression":detail["progression"],"chord":getattr(self,"chord_index",0),"metrics":getattr(self,"metrics",{})})
        if not self.hints and self.active and value.get("target"):value["target"]["prompt"]="Listen, then find the sound on your guitar"
        return value
    def finish(self,completed,reason=""):
        if not self.active:return
        super().finish(completed,reason)
        detail=self.plan["listening"]
        if self.first_origin is not None:self.result["seconds"]=round(max(0,(self.frame-self.first_origin)/self.rate),2)
        self.result.update(type="listening",family=detail["options"]["family"],listeningSettings=detail["options"],choiceWrong=getattr(self,"choice_wrong",0),choiceCorrect=bool(getattr(self,"choice",None)),metrics=getattr(self,"metrics",{}),handTechnique="pitch/phrase metrics only; musical expression is self-assessed")


class Ear(Clock,practice.Session):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs);self.choice=None;self.choice_wrong=0
    def replay(self):
        if not self.active:raise ValueError("This listening run has ended")
        self.hints+=1;self.revision+=1;self.armed=self.ready=False;self.arm_wall=time.monotonic();self.phase="arming";self.previous_timeline=None;self.clock_origin=None;self.quarter=-8
        self._clear_attempt(self.frame);self._feedback("Replay requested — assisted run","ready")

    def answer(self,value):
        if not self.active or self.phase!="reply" or value not in self.plan["listening"]["choices"]:raise ValueError("Wait for the listening model, then choose an answer")
        if self.choice:raise ValueError("Answer already accepted; play it on your guitar")
        if value==self.plan["listening"]["answer"]:self.choice=value;self._feedback("Identified — now find it on your guitar","ready")
        else:self.choice_wrong+=1;self._feedback("Try another listening label","retry")
    def feed(self,reading,frame,count,rate,timeline,bpm,playing,gate,meter=0):
        if not self.active or not self.sync(frame,count,rate,timeline,bpm,playing,meter):return
        if self.quarter<self.plan["listening"]["listenEnd"]:self.phase="listen";self.feedback="Listen to the model; your guitar will answer next";return
        if self.phase!="reply":self.phase="reply";self.origin=frame;self._clear_attempt(frame);self._feedback("Your turn — find the sound","ready")
        if self.plan["listening"]["choices"] and not self.choice:return
        super().feed(reading,frame,count,rate,timeline,bpm,playing,gate)


class Jam(Clock,practice.Session):
    def __init__(self,*args,**kwargs):
        super().__init__(*args,**kwargs);self.mode="free";self.chord_index=0;self.last_event=0;self.pending=None;self.notes=[];self.seen_pitches=set();self.gap_start=None;self.pending_pitch=None;self.pitch_since=None
        self.metrics={"chordToneHits":0,"guideToneHits":0,"spaceBeats":0,"motifReturns":0,"distinctNotes":0,"phrases":0};self.motif=None
    def feed(self,reading,frame,count,rate,timeline,bpm,playing,gate,meter=0):
        if not self.active or not self.sync(frame,count,rate,timeline,bpm,playing,meter):return
        if self.quarter>=self.plan["listening"]["options"]["bars"]*4:self.finish(True);return
        self.phase="improvise";self.elapsed=max(0,(self.frame-self.clock_origin)/rate);self.chord_index=int(self.quarter//4)%4
        family=self.plan["listening"]["options"]["family"];chord=self.plan["listening"]["progression"][self.chord_index]
        scale=self.plan["listening"]["scalePcs"];allowed=chord["pcs"] if family in ("chordTones","application") else [chord["pcs"][1],chord["pcs"][3]] if family=="guideTones" else scale[:3] if family=="restricted" else scale
        signal=reading.get("rms",0)>=gate
        if not signal:
            if self.gap_start is None:self.gap_start=frame
            self.metrics["spaceBeats"]+=count/rate*bpm/60
        else:
            if self.gap_start is not None and frame-self.gap_start>=rate*60/bpm:self.metrics["phrases"]+=1
            self.gap_start=None
        for e in reading.get("events",[]):
            if e["kind"]=="attack" and e["id"]>self.last_event:
                self.last_event=e["id"];at=e.get("correctedFrame",e["frame"])
                if self.clock_origin<=at<self.clock_origin+self.plan["listening"]["options"]["bars"]*4*rate*60/bpm:
                    if self.pending:self.ungraded+=1;self._feedback("Unresolved attack — neutral","neutral")
                    self.pending=e;self.pending_pitch=self.pitch_since=None;self.attacks+=1
        if self.pending and self.frame-self.pending["frame"]>rate*max(.2,reading.get("windowMs",40)/1000+.05):
            self.ungraded+=1;self.pending=None;self._feedback("Unclear attack — neutral","neutral")
        if not reading.get("valid") or not reading.get("noteActive") or reading.get("clipped"):self.pending_pitch=self.pitch_since=None
        if self.pending and self.frame-self.pending["frame"]>=rate*max(.035,reading.get("windowMs",40)/1000) and reading.get("valid") and reading.get("noteActive") and not reading.get("clipped"):
            observed=reading["midiFloat"];midi=round(observed);pc=midi%12
            if self.pending_pitch!=midi:self.pending_pitch=midi;self.pitch_since=frame
            if abs(observed-midi)*100<=self.config["toleranceCents"] and self.frame-self.pitch_since>=rate*.02:
                at=self.pending.get("correctedFrame",self.pending["frame"])
                chord=self.plan["listening"]["progression"][int((at-self.clock_origin)/(rate*60/bpm)//4)%4]
                allowed=chord["pcs"] if family in ("chordTones","application") else [chord["pcs"][1],chord["pcs"][3]] if family=="guideTones" else scale[:3] if family=="restricted" else scale
                self.graded_quarter=math.floor((at-self.clock_origin)/(rate*60/bpm))
                self.pending=None;self.notes.append(midi);self.notes=self.notes[-128:];self.seen_pitches.add(midi);self.metrics["distinctNotes"]=len(self.seen_pitches)
                self.by_note.setdefault(str(midi),{"correct":0,"wrong":0,"missed":0})["correct" if pc in allowed else "wrong"]+=1
                if pc in allowed:
                    self.correct+=1;self.streak+=1;self.best_streak=max(self.best_streak,self.streak);self.metrics["chordToneHits"]+=int(pc in chord["pcs"]);self.metrics["guideToneHits"]+=int(pc in (chord["pcs"][1],chord["pcs"][3]));self._feedback("Tone belongs to the current target set","hit")
                else:self.wrong+=1;self.streak=0;self._feedback("Try a highlighted tone for this constraint","retry")
                if len(self.notes)>=3:
                    motif=(self.notes[-2]-self.notes[-3],self.notes[-1]-self.notes[-2])
                    if self.motif is None:self.motif=motif
                    elif motif==self.motif:self.metrics["motifReturns"]+=1
                self.revision+=1
        if signal:self.active_frames+=count
        if self.quarter>=self.plan["listening"]["options"]["bars"]*4:self.finish(True)
    def finish(self,completed,reason=""):
        if self.active and self.pending:self.ungraded+=1
        self.pending=None
        super().finish(completed,reason)


def session_class(lesson):return Jam if lesson["listening"]["options"]["family"] in JAMS else Ear


def record(progress,result):
    if result["simulated"] or any(r["id"]==result["id"] for r in progress.get("listeningSessions",[])):return
    practice.record(progress,result,namespace="listening")
    rows=progress.setdefault("listeningReview",{});key=result["family"]+":"+str(result["settings"]["root"])+":"+result["settings"]["scale"]
    old=rows.get(key,{"intervalDays":0});clean=result["completed"] and not result["hints"] and not result["choiceWrong"] and result["correct"]>0 and result["wrong"]==0 and result["ungraded"]<=result["correct"]*.25
    if result["family"] in JAMS:clean=clean and result["correct"]>=result["listeningSettings"]["bars"]*2
    days=min(30,max(1,old["intervalDays"]*2)) if clean else 1
    rows[key]={"family":result["family"],"root":result["settings"]["root"],"scale":result["settings"]["scale"],"intervalDays":days,"due":time.time()+days*86400,"clean":clean}
    if len(rows)>256:del rows[min(rows,key=lambda k:rows[k]["due"])]
