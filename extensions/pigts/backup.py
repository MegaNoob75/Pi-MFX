"""Bounded, chunked local JSON backup transfer; no filesystem paths from clients."""
import base64
import json
import time
import uuid

LIMIT=32*1024*1024


class Transfer:
    def __init__(self,runtime):self.runtime=runtime;self.files={};self.finished={}
    def clear(self,ident):
        item=self.files.pop(ident,None)
        if item:item["path"].unlink(missing_ok=True)
    def tick(self):
        for ident,item in list(self.files.items()):
            if time.monotonic()-item["time"]>300:self.clear(ident)
    def export(self,store,library):
        ident=uuid.uuid4().hex;path=self.runtime/(ident+".backup")
        self.prune()
        try:
            with path.open("wb") as f:
                f.write(b'{"schema":"pigts-backup-v1","store":');f.write(json.dumps(store,allow_nan=False,separators=(",",":")).encode());f.write(b',"scores":[')
                for i,row in enumerate(library.listing()):
                    if i:f.write(b",")
                    f.write(json.dumps(library.get(row["id"]),allow_nan=False,separators=(",",":")).encode())
                    if f.tell()>LIMIT:raise ValueError("Backup exceeds 32 MiB; reduce the practice library before exporting")
                f.write(b"]}")
            if path.stat().st_size>LIMIT:raise ValueError("Backup exceeds 32 MiB")
        except Exception:path.unlink(missing_ok=True);raise
        self.files[ident]={"path":path,"kind":"export","size":path.stat().st_size,"time":time.monotonic()}
        return {"id":ident,"size":path.stat().st_size}
    def prune(self):
        self.tick()
        if len(self.files)>=2:raise ValueError("Finish or cancel the other backup transfer first")
    def begin(self,payload,profile):
        self.prune();size=payload.get("size")
        if type(size) is not int or not 1<=size<=LIMIT:raise ValueError("Choose a Pi-GTS JSON backup up to 32 MiB")
        ident=uuid.uuid4().hex;path=self.runtime/(ident+".restore");path.write_bytes(b"")
        self.files[ident]={"path":path,"kind":"restore","size":size,"offset":0,"profile":profile,"time":time.monotonic()};return {"id":ident}
    def item(self,ident,kind):
        item=self.files.get(ident)
        if not item or item["kind"]!=kind:raise ValueError("This backup transfer expired; start again")
        item["time"]=time.monotonic();return item
    def read(self,payload):
        item=self.item(payload.get("id"),"export");offset=payload.get("offset")
        if type(offset) is not int or not 0<=offset<item["size"]:raise ValueError("Invalid backup offset")
        with item["path"].open("rb") as f:f.seek(offset);raw=f.read(49152)
        return {"offset":offset,"data":base64.b64encode(raw).decode()}
    def chunk(self,payload,profile):
        item=self.item(payload.get("id"),"restore")
        if item["profile"]!=profile:raise ValueError("Player changed; restart the restore")
        try:raw=base64.b64decode(payload.get("data",""),validate=True)
        except (ValueError,TypeError):raise ValueError("Invalid backup chunk")
        offset=payload.get("offset")
        if type(offset) is not int or not 1<=len(raw)<=65536 or offset<0 or offset+len(raw)>item["size"]:raise ValueError("Invalid backup offset/size")
        if offset<item["offset"]:
            with item["path"].open("rb") as f:f.seek(offset);prior=f.read(len(raw))
            if prior==raw and offset+len(raw)<=item["offset"]:return {"offset":item["offset"]}
        if offset!=item["offset"]:raise ValueError("Backup chunk out of order")
        with item["path"].open("ab") as f:f.write(raw)
        item["offset"]+=len(raw);return {"offset":item["offset"]}
    def content(self,payload,profile):
        item=self.item(payload.get("id"),"restore")
        if item["profile"]!=profile or item["offset"]!=item["size"]:raise ValueError("Backup restore is incomplete or player changed")
        try:return json.loads(item["path"].read_text(encoding="utf-8"))
        except (ValueError,UnicodeError,RecursionError):raise ValueError("Invalid Pi-GTS JSON backup")


def validate(value):
    if not isinstance(value,dict) or value.get("schema")!="pigts-backup-v1":raise ValueError("Unsupported Pi-GTS backup schema")
    store=value.get("store",{})
    if not isinstance(store,dict):raise ValueError("Invalid backup player store")
    profiles=store.get("profiles")
    if store.get("schema")!=1 or not isinstance(profiles,list) or len(profiles)>32:raise ValueError("Backup must contain at most 32 player profiles")
    scores=value.get("scores",[])
    if not isinstance(scores,list) or len(scores)>64:raise ValueError("Backup exceeds 64 practice copies")
    def bounded(node,depth=0):
        if depth>20:raise ValueError("Backup structure is too deeply nested")
        if isinstance(node,dict):
            if len(node)>4096 or any(not isinstance(k,str) or len(k)>256 for k in node):raise ValueError("Invalid backup object")
            for v in node.values():bounded(v,depth+1)
        elif isinstance(node,list):
            if len(node)>20000:raise ValueError("Backup list is too large")
            for v in node:bounded(v,depth+1)
        elif isinstance(node,str) and len(node)>16000:raise ValueError("Backup text is too large")
        elif isinstance(node,float) and not __import__("math").isfinite(node):raise ValueError("Invalid backup number")
    bounded(value)
    for p in profiles:
        if not isinstance(p,dict) or not isinstance(p.get("name"),str) or not isinstance(p.get("settings"),dict) or not isinstance(p.get("progress"),dict):raise ValueError("Invalid backed-up player")
        progress=p["progress"]
        if progress.get("schema",1)!=1 or not isinstance(progress.get("sessions",[]),list) or len(progress.get("sessions",[]))>500 or any(not isinstance(r,dict) or not isinstance(r.get("id"),str) for r in progress.get("sessions",[])) or not isinstance(progress.get("skills",{}),dict):raise ValueError("Invalid backed-up input-check history")
        settings=p["settings"]
        if settings.get("handedness","right") not in ("left","right"):raise ValueError("Invalid backed-up handedness")
        for key in ("setup","coach","repertoireFingerings","learning"):
            if key in settings and not isinstance(settings[key],dict):raise ValueError("Invalid backed-up "+key)
        edits=settings.get("repertoireFingerings",{})
        if any(not isinstance(rows,dict) for rows in edits.values()) or sum(len(rows) for rows in edits.values())>2048:raise ValueError("Invalid backed-up fingerings")
        for rows in edits.values():
            for position in rows.values():
                if not isinstance(position,dict) or type(position.get("string")) is not int or not 0<=position["string"]<12 or type(position.get("fret")) is not int or not 0<=position["fret"]<=36:raise ValueError("Invalid backed-up fingering position")
        for k,v in p["progress"].items():
            if k.endswith("Sessions") and (not isinstance(v,list) or len(v)>300):raise ValueError("Backup history exceeds 300 sessions")
            if k.endswith("Sessions"):
                for result in v:
                    if not isinstance(result,dict) or not isinstance(result.get("id"),str) or not isinstance(result.get("settings"),dict) or not isinstance(result.get("title"),str):raise ValueError("Malformed backed-up training result")
                    extra={"rhythmSessions":"rhythmSettings","harmonySessions":"harmonySettings","repertoireSessions":"repertoire","listeningSessions":"listeningSettings","studiesSessions":"study","studyGameSessions":"study"}.get(k)
                    if extra and not isinstance(result.get(extra),dict):raise ValueError("Missing backed-up exercise settings")
                    if k=="repertoireSessions" and not isinstance(result["repertoire"].get("options"),dict):raise ValueError("Missing backed-up passage settings")
                    if k=="arcadeSessions" and not isinstance(result.get("score"),(int,float)):raise ValueError("Invalid backed-up arcade score")
                    review=result.get("selfReview")
                    if review is not None and (not isinstance(review,dict) or not isinstance(review.get("ratings"),dict) or set(review["ratings"])!={"clarity","relaxation","expression"} or any(type(x) is not int or not 1<=x<=5 for x in review["ratings"].values())):raise ValueError("Invalid backed-up self-assessment")
                    for field in ("created","correct","wrong","missed","ungraded","hints","seconds"):
                        if not isinstance(result.get(field),(int,float)) or isinstance(result[field],bool) or result[field]<0:raise ValueError("Invalid backed-up result metric")
            if k.endswith("Totals"):
                if not isinstance(v,dict):raise ValueError("Invalid backed-up totals")
                for field in ("sessions","completed","seconds","activeSeconds","correct","wrong","missed","ungraded","attacks","bestStreak"):
                    if not isinstance(v.get(field),(int,float)) or isinstance(v[field],bool) or v[field]<0:raise ValueError("Invalid backed-up lifetime total")
                for field in ("byFamily","byMode","byKey","byNote","bySetup"):
                    if not isinstance(v.get(field),dict) or any(not isinstance(b,dict) for b in v[field].values()):raise ValueError("Invalid backed-up progress buckets")
                    for bucket in v[field].values():
                        required=("correct","wrong","missed") if field=="byNote" else ("sessions","correct","wrong","missed","ungraded","seconds","cleanBpm","lastUsed")
                        if any(key not in bucket for key in required):raise ValueError("Incomplete backed-up progress bucket")
                        if any(not isinstance(n,(int,float)) or isinstance(n,bool) or n<0 for n in bucket.values()):raise ValueError("Invalid backed-up bucket metric")
        for key in ("listeningReview","repertoirePassages","arcadeBests"):
            rows=p["progress"].get(key,{})
            if not isinstance(rows,dict) or len(rows)>256 or any(not isinstance(row,dict) for row in rows.values()):raise ValueError("Invalid backed-up "+key)
        for row in p["progress"].get("listeningReview",{}).values():
            if not isinstance(row.get("family"),str) or not isinstance(row.get("due"),(int,float)) or type(row.get("root")) is not int or not 0<=row["root"]<=11 or not isinstance(row.get("scale"),str) or type(row.get("intervalDays")) is not int:raise ValueError("Invalid backed-up review date")
    return profiles,scores
