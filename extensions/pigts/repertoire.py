"""Private repertoire copies, passage planning and existing detector/clock scoring."""
import bisect
import hashlib
import importlib.util
import json
import math
from pathlib import Path


def component(name):
    spec=importlib.util.spec_from_file_location("repertoire_"+name,Path(__file__).with_name(name+".py"))
    module=importlib.util.module_from_spec(spec);spec.loader.exec_module(module);return module


music=component("music");practice=component("practice");harmony=component("harmony");rhythm=component("rhythm")
STRATEGIES={"section":"Small section","overlap":"Overlapping pairs of bars","backward":"Backward chaining","assemble":"Progressive assembly",
    "rhythmFirst":"Rhythm first","memory":"Memorization","continuous":"Continuous performance","transfer":"Transfer +2 / +5 semitones"}
METHOD_HELP={"section":"Repeat a small selected passage until it feels comfortable.","overlap":"Work through pairs of neighbouring bars, sharing one bar so joins become familiar.","backward":"Start with the final bar, then add the preceding bar on each pass.","assemble":"Begin with the first bar and add one more bar on each pass.","rhythmFirst":"Play any clear attacks at the imported note times before adding pitch accuracy.","memory":"Study the preview, then recall the passage with answers hidden. Reveal is marked assisted.","continuous":"Play the selected passage from start to finish without a section break.","transfer":"Repeat the phrase in its original key, then two and five semitones higher."}
DEFAULTS={"piece":"","track":"","startBar":1,"endBar":4,"mode":"wait","bpm":80,"speed":100,"tempo":"fixed","loops":1,
    "tuningKey":"","strategy":"section","poly":"arpeggio","transpose":0,"fileTuning":True,"tuningConfirmed":False,"accompaniment":"none","click":True,"view":"tab"}


def settings(patch,previous=None):
    if not isinstance(patch,dict):raise ValueError("Choose repertoire settings")
    value={**DEFAULTS,**{k:v for k,v in (previous or {}).items() if k in DEFAULTS},**{k:v for k,v in patch.items() if k in DEFAULTS}}
    for k,choices in (("mode",("wait","timed")),("tempo",("fixed","source")),("strategy",STRATEGIES),("poly",("melody","arpeggio","strum")),("accompaniment",("none","model","other","both")),("view",("tab","staff","highway"))):
        if value[k] not in choices:raise ValueError("Invalid repertoire "+k)
    for k,lo,hi in (("startBar",1,2048),("endBar",1,2048),("bpm",30,240),("speed",25,150),("loops",1,16),("transpose",-12,12)):music.integer(value[k],lo,hi,k)
    for k in ("fileTuning","tuningConfirmed","click"):
        if type(value[k]) is not bool:raise ValueError("Invalid repertoire "+k)
    for k in ("piece","track","tuningKey"):
        if not isinstance(value[k],str) or len(value[k])>40:raise ValueError("Invalid repertoire selection")
    if previous and any(value[k]!=previous.get(k) for k in ("piece","track","fileTuning")):value["tuningConfirmed"]=False
    return value


def original():
    """An original MIT-licensed study, not a transcription of a copyrighted song."""
    events=[{"quarter":i/2,"duration":.5,"notes":[{"midi":n,"duration":.5}],"sourceBar":i//8+1} for i,n in enumerate([60,62,64,67,64,62,60,55,57,60,64,67,65,64,62,60,60,64,67,72,71,67,64,62,60,62,64,65,67,64,62,60])]
    return {"schema":"pigts-score-v1","title":"First Light · original study","artist":"Pi-GTS","rights":"MIT · original Pi-GTS study; repository LICENSE","format":"Original","tracks":[{"id":"guitar","name":"Guitar","courses":[[40],[45],[50],[55],[59],[64]],"capo":0,"events":events}]}


def tuning(config,track,options):
    if options["fileTuning"] and track["courses"]:
        if len(track["courses"])>12:raise ValueError("Unsupported string count")
        config=music.settings({"courses":track["courses"],"capo":track["capo"],"tuningLabel":"Imported tuning","fromFret":0,"strings":[],"toFret":min(24,config["frets"]-track["capo"])},config)
    return config


def strum_positions(preferred,board,edits):
    """Bounded exact-pitch assignment: a course cannot use two frets at once."""
    beam=[(0,[],{})]
    for target in preferred:
        choices=[c for c in board if target["midi"] in c["pitches"]]
        fixed=(edits or {}).get(target["editKey"])
        if fixed:choices=[c for c in choices if c["string"]==fixed["string"] and c["fret"]==fixed["fret"]]
        candidates=[]
        for cost,positions,courses in beam:
            for cell in choices:
                string,fret=cell["string"],cell["fret"]
                if string in courses and courses[string]!=fret:continue
                assigned={**courses,string:fret};frets=[f for f in assigned.values() if f]
                if frets and max(frets)-min(frets)>5:continue
                penalty=0 if (string,fret)==(target["string"],target["fret"]) else 1
                candidates.append((cost+penalty+fret*.02,positions+[{**target,"string":string,"fret":fret}],assigned))
        beam=sorted(candidates,key=lambda c:c[0])[:128]
        if not beam:raise ValueError("This exact chord doesn't fit one fret per course in a five-fret hand span. Choose arpeggio/melody or adjust the suggested fingerings.")
    return min(beam,key=lambda c:c[0])[1]


def plan(score,ident,config,options,edits=None):
    options=settings(options);track=next((t for t in score["tracks"] if t["id"]==options["track"]),None)
    if track is None:raise ValueError("Choose a track before practising")
    if track["percussion"]:raise ValueError("Choose a pitched guitar or melody track; percussion is not a pitch exercise")
    config=tuning(config,track,options)
    config=music.settings({"mode":"wait","rounds":1,"duration":0,"click":False,"ladder":False,"family":"formula","bpm":options["bpm"],"maximumBpm":max(config["maximumBpm"],options["bpm"])},config)
    first,last=options["startBar"]-1,options["endBar"]
    if first>=last or last>len(score["bars"]):raise ValueError("Choose a valid start/end bar in this piece")
    indices=list(range(first,last));strategy=options["strategy"]
    if strategy=="rhythmFirst" and options["mode"]!="timed":raise ValueError("Rhythm-first needs timed mode; choose Perform with engine clock")
    chunks=[indices]
    if strategy=="overlap":chunks=[indices[i:i+2] for i in range(max(1,len(indices)-1))]
    elif strategy=="backward":chunks=[indices[i:] for i in range(len(indices)-1,-1,-1)]
    elif strategy=="assemble":chunks=[indices[:i] for i in range(1,len(indices)+1)]
    elif strategy=="transfer":chunks=[indices]*3
    chunks=chunks*options["loops"]
    tempos=score["tempos"];tempo_q=[t["quarter"] for t in tempos]
    def tempo(q):return tempos[max(0,bisect.bisect_right(tempo_q,q)-1)]["bpm"]
    initial=tempo(score["bars"][first]["quarter"])
    bpm=options["bpm"] if options["tempo"]=="fixed" else initial*options["speed"]/100
    if not 30<=bpm<=240:raise ValueError("Initial practice tempo must be 30–240 BPM; adjust speed")
    def warp(a,b):
        if options["tempo"]=="fixed":return b-a
        cuts=[a]+[q for q in tempo_q if a<q<b]+[b]
        return sum((y-x)*initial/tempo(x) for x,y in zip(cuts,cuts[1:]))
    steps=[];cursor=0;warnings=list(score["warnings"]);used=music.positions(music.settings({"fromFret":0,"strings":[],"toFret":config["frets"]-config["capo"]},config));cue_notes=[]
    config["bpm"]=bpm
    setup=hashlib.sha256(json.dumps([config["courses"],config["capo"],options["transpose"]]).encode()).hexdigest()[:12]
    event_positions=sorted({e["quarter"] for e in track["events"]})
    bar_positions=[x["quarter"] for x in score["bars"]]
    for ci,chunk in enumerate(chunks):
        a=score["bars"][chunk[0]]["quarter"];endbar=score["bars"][chunk[-1]];b=endbar["quarter"]+endbar["duration"]
        extra=[0,2,5][ci%3] if strategy=="transfer" else 0
        for event in track["events"]:
            if not a<=event["quarter"]<b:continue
            notes=sorted(event["notes"],key=lambda n:n["midi"])
            if options["poly"]=="melody":notes=notes[-1:]
            next_index=bisect.bisect_right(event_positions,event["quarter"]+1e-7)
            next_q=event_positions[next_index] if next_index<len(event_positions) else b
            duration=warp(event["quarter"],min(b,next_q))
            groups=[notes] if options["poly"]=="strum" else [[n] for n in notes]
            for ni,group in enumerate(groups):
                q=cursor+warp(a,event["quarter"])+ni*duration/len(groups);pitches=[n["midi"]+options["transpose"]+extra for n in group];positions=[]
                for n,pitch in zip(group,pitches):
                    candidates=[c for c in used if pitch in c["pitches"]]
                    if not candidates:raise ValueError(f"{music.note_name(pitch)} has no position in this tuning/neck; change transposition, track or tuning")
                    key=f"{setup}:{event['id']}:{n['midi']}:{extra}";edit=(edits or {}).get(key)
                    preferred=edit or ({"string":n["string"],"fret":n["fret"]} if "string" in n else {})
                    cell=next((c for c in candidates if c["string"]==preferred.get("string") and c["fret"]==preferred.get("fret")),min(candidates,key=lambda c:(abs(c["fret"]-5),c["fret"])))
                    positions.append({"string":cell["string"],"fret":cell["fret"],"midi":pitch,"editKey":key})
                if len(group)>1:positions=strum_positions(positions,used,edits)
                bar=max(0,bisect.bisect_right(bar_positions,event["quarter"])-1)+1
                label=" + ".join(music.note_name(p) for p in pitches)
                step={"index":len(steps),"midi":pitches[-1],"accepts":pitches,"pitchClass":False,"note":label,"prompt":f"Bar {bar} · {label}","position":positions[-1],"positions":positions,"finger":None,"root":config["root"],
                    "targetKind":"chord" if len(group)>1 else "note","chordNotes":pitches if len(group)>1 else [],"chord":{"pcs":sorted({p%12 for p in pitches})},"quarter":q,"durationQuarter":duration/len(groups),"kind":"hit","marker":"♪","accent":False,"groupStart":ni==0,"bar":bar,"sourceBar":event["sourceBar"],"gateQuarter":None,"techniques":[n["technique"] for n in group]}
                steps.append(step)
                if len(steps)>512:raise ValueError("Select a shorter passage or fewer loops (512 targets per run)")
                if options["accompaniment"] in ("model","both"):cue_notes.extend((q,p,min(.5,n["duration"]*60/bpm)) for p,n in zip(pitches,group))
        if options["accompaniment"] in ("other","both"):
            for other in score["tracks"]:
                if other["id"]==track["id"] or other["percussion"]:continue
                for e in other["events"]:
                    if a<=e["quarter"]<b:cue_notes.extend((cursor+warp(a,e["quarter"]),n["midi"]+options["transpose"]+extra,min(.5,n["duration"]*60/bpm)) for n in e["notes"])
        cursor+=warp(a,b)
        if cursor>256:raise ValueError("Select a shorter passage or fewer loops (256 quarter-note units per run)")
    if not steps:raise ValueError("This track has no pitches in the selected passage")
    if len(steps)>512 or cursor>256:raise ValueError("Select a shorter passage or fewer loops (512 targets / 256 quarter-note units per run)")
    # Simultaneous voices remain one chord; monophonic grading needs a slower or reduced arrangement.
    if options["mode"]=="timed" and options["poly"]=="strum":raise ValueError("Strummed chord estimates need wait mode; choose melody or arpeggio for timed play")
    if options["mode"]=="timed" and any(s["durationQuarter"]*60/bpm<.10 for s in steps):raise ValueError("Some targets are less than 100 ms apart; slow down or use wait mode / melody")
    lead=math.ceil(max(8,bpm/30)/4)*4;cues=[]
    if options["click"] and options["mode"]=="timed":
        # One repeating quarter click shares the guide cycle. Keeping the existing bounded cue engine unchanged.
        if math.ceil(cursor)>64:raise ValueError("Click passages support 64 quarter notes per run; select a shorter passage or turn off the click")
        cues=[{"voice":0,"quarter":q,"frequency":1760 if q%4==0 else 1320,"gain":.1,"seconds":.025} for q in range(math.ceil(cursor))]
    if options["mode"]!="timed":cue_notes=[]
    lanes=[[],[]]
    for q,p,d in sorted(cue_notes):
        if not 30<=440*2**((p-69)/12)<=2500:continue
        lane=min(range(2),key=lambda i:lanes[i][-1]["quarter"]+lanes[i][-1]["seconds"]*bpm/60 if lanes[i] else -1)
        if lanes[lane] and q<lanes[lane][-1]["quarter"]+lanes[lane][-1]["seconds"]*bpm/60:continue
        lanes[lane].append({"voice":lane+1,"quarter":q,"frequency":440*2**((p-69)/12),"gain":.055,"seconds":max(.005,d)})
    if any(len(lane)>64 for lane in lanes):raise ValueError("Accompaniment exceeds 64 notes per voice; select a shorter passage or turn it off")
    cues+=lanes[0]+lanes[1]
    if cue_notes:warnings.append("Accompaniment is a reduced two-voice sine pitch guide; dense chords/overlaps and original instrument effects are omitted")
    if options["poly"]=="arpeggio":warnings.append("Chord notes are spread into an arpeggio practice arrangement; it is not the original chord attack rhythm")
    meaningful={"rules":2,"piece":ident,"track":track["id"],"options":{k:v for k,v in options.items() if k not in ("view","tuningConfirmed","tuningKey")},"setup":music.signature(config),"fingerings":edits or {}}
    config["mode"]="wait";config["click"]=False
    lesson={"id":hashlib.sha256(json.dumps(meaningful,sort_keys=True).encode()).hexdigest()[:20],"title":score["title"],"instructions":METHOD_HELP[strategy]+" Review tuning before starting. Physical strings and technique are guided; imported sustain lengths are not graded.","settings":config,"steps":steps,"rootName":music.NAMES[config["root"]],"scaleName":"Repertoire","positionVerification":"pitch-only","seed":0,
        "repertoire":{"piece":ident,"track":track["id"],"options":options,"tuning":config["courses"],"capo":config["capo"],"warnings":warnings,"endQuarter":cursor,"setup":setup},
        "harmony":harmony.settings({"family":"buildChord","verification":"strum" if options["poly"]=="strum" else "notes","timeout":0}),"voicings":[]}
    if options["mode"]=="timed":
        lesson["rhythm"]=rhythm.settings({"family":"subdivisions","bpm":round(bpm),"bars":min(16,max(2,math.ceil(cursor/4))),"beats":4,"unit":4,"verification":"onset" if strategy=="rhythmFirst" else "pitch","accompaniment":"none","click":"off"})
        lesson["rhythm"]["bpm"]=bpm;lesson["rhythm"]["bars"]=math.ceil(cursor/4)
        lesson["guide"]={"startQuarter":lead,"endQuarter":lead+cursor,"cycleQuarters":max(.25,cursor),"cues":cues}
    elif options["accompaniment"]!="none":lesson["repertoire"]["warnings"].append("Accompaniment runs only in timed mode; wait mode follows your pace")
    return lesson


class Details:
    def __init__(self,*args,**kwargs):
        self.bar_results={}
        super().__init__(*args,**kwargs)
    def collect_bar(self,index,before):
        bar=str(self.plan["steps"][index]["bar"]);bucket=self.bar_results.setdefault(bar,{"correct":0,"wrong":0,"missed":0,"ungraded":0})
        for key in bucket:bucket[key]+=getattr(self,key)-before[key]
    def state(self,full=False):
        value=super().state(full);details=self.plan["repertoire"]
        value.update(kind="repertoire",repertoire=details if full else {k:details[k] for k in ("piece","track","options")})
        if value.get("target"):
            step=self.target();value["target"].update({k:step[k] for k in ("positions","quarter","bar","sourceBar","techniques")})
        return value
    def finish(self,completed,reason=""):
        if not self.active:return
        super().finish(completed,reason)
        if "rhythm" in self.plan:self.result["verification"]="attack timing only" if self.plan["rhythm"]["verification"]=="onset" else "attack timing and exact pitches"
        self.result.update(type="repertoire",family=self.plan["repertoire"]["options"]["strategy"],repertoire=self.plan["repertoire"],targetCount=len(self.plan["steps"]),byBar=self.bar_results)


class Wait(Details,harmony.Session):
    def feed(self,*args,**kwargs):
        if not self.active:return
        index=self.index;before={k:getattr(self,k) for k in ("correct","wrong","missed","ungraded")}
        super().feed(*args,**kwargs);self.collect_bar(index,before)


class Timed(Details,rhythm.Session):
    def close_slot(self,index):
        before={k:getattr(self,k) for k in ("correct","wrong","missed","ungraded")}
        super().close_slot(index);self.collect_bar(index,before)
    def confirms_pitch(self,reading,step):
        return reading.get("valid") and reading.get("noteActive") and abs(reading["midiFloat"]-step["midi"])*100<=self.config["toleranceCents"]


def session_class(lesson):return Timed if "rhythm" in lesson else Wait


def record(progress,result):
    if result["simulated"] or any(r["id"]==result["id"] for r in progress.get("repertoireSessions",[])):return
    practice.record(progress,result,namespace="repertoire")
    rows=progress.setdefault("repertoirePassages",{});key=result["comparisonKey"]
    bucket=rows.setdefault(key,{"piece":result["repertoire"]["piece"],"title":result["title"],"track":result["repertoire"]["track"],"options":result["repertoire"]["options"],"runs":0,"byBar":{},"lastUsed":0,"cleanBpm":0})
    bucket["runs"]+=1;bucket["lastUsed"]=result["created"];bucket["cleanBpm"]=max(bucket["cleanBpm"],result["cleanBpm"])
    for bar,counts in result.get("byBar",{}).items():
        target=bucket["byBar"].setdefault(bar,{k:0 for k in counts})
        for k,v in counts.items():target[k]+=v
    if len(rows)>256:del rows[min(rows,key=lambda k:rows[k]["lastUsed"])]
