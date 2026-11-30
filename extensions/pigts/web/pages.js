/* Page shell: one visible route, one copy of each controller, stable sessions. */
(() => {
    "use strict";
    const $=id=>document.getElementById(id), root=$("lab"), bridge=window.pigtsSetupBridge;
    const routes={lab:["Fretboard Lab","Patterns, tuning and the neck"],practice:["Practice","Build your note skills"],
        harmony:["Harmony & Technique","Chords, voicings and technique pathways"],arcade:["Arcade","Play with your guitar"],
        progress:["Progress","Your practice and game records"],settings:["Settings & Setup","Players, connection and guided setup"],
        rhythm:["Rhythm & Groove","Timing, space and accompaniment"],repertoire:["Repertoire & Imports","Your music, one passage at a time"],
        listening:["Ear Training","Hear it, then find it on your guitar"],improvisation:["Improvisation","Chords, tones and musical phrases"],coach:["Practice Coach","A focused workout for today"],data:["Backup & Data","Export and restore local practice records"]};
    const groups=[["TRAIN",["lab","practice","harmony","rhythm","listening","improvisation"]],["PLAY & REVIEW",["arcade","progress","repertoire","coach"]],["SYSTEM",["settings","data"]]];
    const pageNodes={},buttons={},savedScroll=new Map();
    let current="",snapshot=bridge.getState(),streamBoot="",streamSequence=0;
    const nav=document.createElement("nav"); nav.className="gts-navigation"; nav.setAttribute("aria-label","Pi-GTS pages");
    root.before(nav);
    const heading=document.createElement("div"); heading.className="gts-page-heading";
    const title=document.createElement("h2"),subtitle=document.createElement("p"); title.tabIndex=-1; heading.append(title,subtitle); root.before(heading);
    const banner=document.createElement("div"); banner.className="gts-session-banner"; banner.hidden=true;
    const status=document.createElement("span"),resume=document.createElement("button"),stop=document.createElement("button");
    resume.type=stop.type="button"; resume.textContent="Return to session"; stop.textContent="Finish session"; stop.className="secondary";
    banner.append(status,resume,stop); root.before(banner);
    for(const [id,[label]] of Object.entries(routes)) { const node=document.createElement("section"); node.id="page-"+id; node.className="gts-page"; node.hidden=true; node.setAttribute("aria-label",label); root.append(node); pageNodes[id]=node; }
    for(const [label,ids] of groups) {
        const group=document.createElement("div"),name=document.createElement("span"); group.className="gts-nav-group"; name.textContent=label; group.append(name);
        for(const id of ids) {
            const button=document.createElement("button"); button.type="button"; button.textContent=routes[id][0]; button.dataset.route=id;

            button.id=id==="lab" ? "tab-board" : "tab-"+id;
            button.addEventListener("click",()=>go(id)); buttons[id]=button; group.append(button);
        }
        nav.append(group);
    }
    document.querySelector(".lab-tabs").remove();
    pageNodes.lab.append(document.querySelector(".lab-hero"),$("lab-config"));
    pageNodes.practice.append($("practice-panel")); $("practice-panel").hidden=false;
    const practiceBoard=document.createElement("div"); pageNodes.practice.append(practiceBoard);
    pageNodes.arcade.append($("arcade-panel")); $("arcade-panel").hidden=false;
    const helper=document.createElement("details"),helperTitle=document.createElement("summary"),arcadeBoard=document.createElement("div");
    helper.className="gts-board-helper"; helperTitle.textContent="Fretboard helper"; helper.append(helperTitle,arcadeBoard); pageNodes.arcade.append(helper);
    pageNodes.progress.append($("progress-panel"),document.querySelector(".arcade-records")); $("progress-panel").hidden=false;
    const progressTabs=document.createElement("div"); progressTabs.className="gts-progress-tabs"; progressTabs.setAttribute("aria-label","Progress categories"); pageNodes.progress.prepend(progressTabs);
    const progressViews={},progressButtons={}; let progressView="practice";
    function selectProgress(id) { if(!progressViews[id]) return; progressView=id; for(const key of Object.keys(progressViews)) { progressViews[key].hidden=key!==id; progressButtons[key].setAttribute("aria-pressed",String(key===id)); } }
    function registerProgress(id,node,label) { progressViews[id]=node; const button=document.createElement("button"); button.type="button"; button.className="secondary"; button.textContent=label; button.addEventListener("click",()=>selectProgress(id)); progressButtons[id]=button; if(["harmony","rhythm","repertoire","listening"].includes(id)&&progressButtons.arcade)progressTabs.insertBefore(button,progressButtons.arcade);else progressTabs.append(button);pageNodes.progress.append(node);selectProgress(progressView); }
    registerProgress("practice",$("progress-panel"),"Practice");
    const arcadeRecords=document.querySelector(".arcade-records"); arcadeRecords.open=true; registerProgress("arcade",arcadeRecords,"Arcade");
    pageNodes.settings.append($("setup-offer"),$("setup-panel"),$("connection-tools")); $("connection-tools").open=true;
    for(const id of ["practice","arcade"]) {
        const row=document.createElement("div"),copy=document.createElement("span"),button=document.createElement("button"); row.className="gts-context"; copy.textContent="Tuning, key, scale and neck range are shared with Fretboard Lab."; button.type="button"; button.className="secondary"; button.textContent="Edit training pattern"; button.addEventListener("click",()=>go("lab")); row.append(copy,button); pageNodes[id].prepend(row);
    }
    const recordsLink=document.createElement("button"); recordsLink.type="button"; recordsLink.className="secondary"; recordsLink.textContent="View arcade records"; recordsLink.addEventListener("click",()=>{go("progress");selectProgress("arcade");}); $("arcade-panel").append(recordsLink);
    function routeSession() { const s=snapshot?.practice; return s?.kind==="arcade" ? "arcade" : s?.kind==="harmony" ? "harmony" : s?.kind==="listening" ? (["motif","space","restricted","chordTones","guideTones","application"].includes(s.listening?.family)?"improvisation":"listening") : s?.kind==="repertoire" ? "repertoire" : s?.kind==="rhythm" ? "rhythm" : "practice"; }
    function updateBanner() { const s=snapshot?.practice; banner.hidden=!s?.active; status.textContent=s?.active ? `${s.title} · ${s.rhythm?.hideCursor?"silent bars":`${s.correct} correct`}${s.simulated ? " · simulated" : ""}` : "";for(const[id,button]of Object.entries(buttons))button.disabled=!!snapshot?.setup&&id!=="settings"; }
    function render(id,focus=false) {
        if(!routes[id]) id="lab";
        if(snapshot?.setup&&id!=="settings"){id="settings";history.replaceState(null,"","#settings");}
        if(current===id) return;
        const previous=current;
        if(previous) savedScroll.set(previous,window.scrollY);
        current=id;
        for(const [key,node] of Object.entries(pageNodes)) { node.hidden=key!==id; buttons[key].setAttribute("aria-current",key===id ? "page" : "false"); buttons[key].setAttribute("aria-pressed",String(key===id)); }
        const board=$("board-panel"); board.hidden=false;
        (id==="practice" ? practiceBoard : id==="arcade" ? arcadeBoard : pageNodes.lab).append(board);
        title.textContent=routes[id][0]; subtitle.textContent=routes[id][1]; document.title=`${routes[id][0]} · Pi-GTS`;
        window.scrollTo({top:savedScroll.get(id) || 0,behavior:"instant"}); if(focus) title.focus({preventScroll:true});
        window.dispatchEvent(new CustomEvent("pigts:page",{detail:{page:id,previous}}));
    }
    function go(id) { id=id==="board" ? "lab" : id; if(!routes[id]) id="lab"; if(snapshot?.setup)id="settings";if(location.hash!=="#"+id) location.hash=id; render(id,true); }
    window.addEventListener("hashchange",()=>render(location.hash.slice(1),true));
    resume.addEventListener("click",()=>go(routeSession()));
    stop.addEventListener("click",async()=>{ const s=snapshot?.practice; if(!s?.active) return; stop.disabled=true; try { await bridge.call("practice/stop",{id:s.id}); } catch(error) { status.textContent=error.message; } finally { stop.disabled=false; } });
    window.addEventListener("pigts:state",event=>{ snapshot=event.detail; updateBanner(); if(snapshot.setup) go("settings"); });
    window.addEventListener("pigts:practice",event=>{ const value=event.detail; if(streamBoot!==value.bootId) { streamBoot=value.bootId; streamSequence=0; } if(value.sequence<=streamSequence) return; streamSequence=value.sequence; snapshot={...snapshot,practice:value.practice}; updateBanner(); });
    $("setup-open").addEventListener("click",()=>go("settings"));
    window.pigtsPages={go,current:()=>current,page:id=>pageNodes[id],registerProgress,showProgress:id=>{go("progress");selectProgress(id);}};
    render(location.hash.slice(1) || "lab");
})();
