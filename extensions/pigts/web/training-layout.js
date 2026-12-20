/* Layout only: keep controller IDs and mounted nodes, foreground the playing area. */
(() => {
    "use strict";
    const $=id=>document.getElementById(id),pages=window.pigtsPages;
    function disclosure(label,children){const details=document.createElement("details"),summary=document.createElement("summary");details.className="training-options";summary.textContent=label;details.append(summary,...children);return details;}
    const page=pages.page("practice"),panel=$("practice-panel"),runbar=$("practice-start").closest(".actions"),live=$("practice-live"),result=$("practice-result");
    const settings=[];for(const node of [...panel.children]){if(node===runbar||node===live||node.id==="practice-result")continue;settings.push(node);}
    const options=disclosure("Exercise & practice options",settings);panel.replaceChildren(options);panel.classList.add("practice-options-shell");runbar.classList.add("training-runbar");live.classList.add("training-feedback");
    const favourites=page.querySelector(".learning-actions");if(favourites)options.append(favourites);
    const study=page.querySelector(".study-player");page.prepend(runbar,panel,live);if(study)live.after(study);
    // The result remains in the playing page rather than inside a closed settings panel.
    page.append(result);
    const board=$("board-panel"),toolbar=board.querySelector(".position-toolbar"),actions=$("lab-demo").closest(".actions"),guide=board.querySelector(".fretboard-guide");
    const displayOptions=disclosure("Fretboard display, positions & learning tools",[toolbar,$("lab-position-help"),guide,actions]);board.append(displayOptions);board.querySelector(".board-heading").classList.add("training-board-heading");
    const labPage=pages.page("lab"),labBar=document.createElement("div");labBar.className="training-runbar actions";
    const labOptions=disclosure("Tuning, key, scale & fret range",[labPage.querySelector(".lab-hero"),$("lab-config")]);labPage.prepend(labBar,labOptions);
    if($("lab-chord-finder"))labBar.prepend($("lab-chord-finder"));
    const focusButtons=[];
    let autoFocus=window.pigtsSetupBridge.getState()?.appearance?.focusOnStart!==false,active="";
    function focus(on){document.documentElement.dataset.gtsFocus=String(on);for(const b of focusButtons){b.textContent=on?"Exit focus":"Focus on playing area";b.setAttribute("aria-pressed",String(on));}if(on){for(const d of document.querySelectorAll(".training-options"))d.open=false;window.scrollTo({top:0,behavior:"instant"});}window.dispatchEvent(new CustomEvent("pigts:layout"));}
    function organize(container,startId,stageSelector,label){
        const start=$(startId);if(!start)return;const runbar=start.closest(".actions,.repertoire-actions");const stage=container.querySelector(stageSelector);if(!runbar||!stage)return;
        runbar.classList.add("training-runbar");
        const owner=start.closest("section.card,.arcade-settings")||container;
        const settings=[...owner.children].filter(n=>n!==runbar&&n!==stage&&n.nodeName!=="SCRIPT");
        const extra=[...container.children].filter(n=>/hero|heading|categories|arcade-games/.test(n.className||"")&&n!==owner&&n!==stage);
        const details=disclosure(label,[...extra,...settings]);
        if(owner!==container){owner.replaceChildren(details);owner.classList.add("training-settings-shell");container.prepend(runbar,owner,stage);}
        else container.prepend(runbar,details,stage);
    }
    organize(pages.page("harmony"),"harmony-start",".harmony-workspace","Harmony exercise & options");
    organize(pages.page("rhythm"),"rhythm-start",".rhythm-stage","Rhythm exercise & options");
    organize($("arcade-panel"),"arcade-start",".arcade-stage","Choose game & options");
    // Ear/improvisation share a movable workspace; keep controls and stage inside it.
    const ear=$("ear-start");if(ear){const workspace=ear.closest("section.card"),stage=workspace.querySelector(".ear-stage,.listening-stage")||$("ear-canvas")?.parentElement,runbar=ear.closest(".actions");if(stage&&runbar&&stage!==workspace){const settings=[...workspace.children].filter(n=>n!==runbar&&n!==stage);const details=disclosure("Ear / improvisation exercise & options",settings);runbar.classList.add("training-runbar");workspace.classList.add("training-workspace");workspace.replaceChildren(runbar,details,stage);}}
    organize(pages.page("repertoire"),"rep-start",".repertoire-stage","Passage, tuning & import options");
    // Import/library controls stay reachable but do not precede the performance area.
    const rep=pages.page("repertoire");for(const section of [...rep.children]){if(section.querySelector?.("#rep-import")){const details=disclosure("Library & imports",[...section.children]);section.replaceChildren(details);section.classList.add("training-settings-shell");}}
    for(const id of ["harmony-message","rhythm-message","ear-message","rep-message","arcade-message"]){const notice=$(id),details=notice?.closest(".training-options");if(details)details.parentElement.append(notice);}
    for(const bar of document.querySelectorAll(".training-runbar")){const b=document.createElement("button");b.type="button";b.className="secondary";b.textContent="Focus on playing area";b.setAttribute("aria-pressed","false");b.onclick=()=>focus(document.documentElement.dataset.gtsFocus!=="true");focusButtons.push(b);bar.append(b);}
    function compact(){focus(false);document.documentElement.dataset.gtsTraining=String(["practice","lab","harmony","rhythm","arcade","listening","improvisation","repertoire"].includes(pages.current()));if(active&&autoFocus&&document.documentElement.dataset.gtsTraining==="true")focus(true);}
    window.addEventListener("pigts:page",compact);compact();
    document.addEventListener("toggle",()=>window.dispatchEvent(new CustomEvent("pigts:layout")),true);
    window.addEventListener("keydown",e=>{if(e.key==="Escape"&&document.documentElement.dataset.gtsFocus==="true"){focus(false);e.preventDefault();}});
    window.addEventListener("pigts:state",e=>{autoFocus=e.detail.appearance?.focusOnStart!==false;});
    window.addEventListener("pigts:practice",e=>{const session=e.detail.practice;if(session?.active&&session.id!==active){active=session.id;for(const details of document.querySelectorAll(".training-options"))details.open=false;if(document.documentElement.dataset.gtsTraining==="true"){if(autoFocus)focus(true);window.scrollTo({top:0,behavior:"instant"});}}else if(!session?.active&&active){active="";focus(false);}});
})();
