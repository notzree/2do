"""Inspect action graphs for dead ends; check selected progress obligations in a stable environment."""
import argparse,json,re,shutil,subprocess,tempfile
from pathlib import Path
root=Path(__file__).resolve().parent
p=argparse.ArgumentParser();p.add_argument('--engine',default='everystate');p.add_argument('--record',action='store_true');args=p.parse_args()
catalog=json.loads((root/'catalog.json').read_text())
# Deliberate terminal states are allowed in the safety checks. Inspect ALL sinks
# from the full type-only action graph, rather than stopping at the first one.
graphs={};checks=[]
with tempfile.TemporaryDirectory() as work:
    tmp=Path(work);cfg=tmp/'model.cfg';dot=tmp/'model.dot'
    cfg.write_text('SPECIFICATION Spec\nINVARIANT TypeOK\nCHECK_DEADLOCK FALSE\n')
    for model in catalog:
        run=subprocess.run([args.engine,'-json','-config',str(cfg),'-dump','dot,actionlabels',str(dot),str(root/'models'/(model+'.tla'))],capture_output=True,text=True,check=True)
        lines=dot.read_text().splitlines()
        states={m[1]:json.loads(m[2]) for l in lines if (m:=re.match(r'^(-?\d+) \[label=("(?:[^"\\]|\\.)*")',l))}
        # Graph dump can use negative signed state fingerprints.
        outgoing={m[1] for l in lines if (m:=re.match(r'^(-?\d+) -> (-?\d+)',l))}
        stats=json.loads(run.stdout.strip().splitlines()[-1])
        assert len(states)==stats['distinct'],model
        graphs[model]={'states':len(states),'dead_ends':[states[k] for k in states if k not in outgoing]}
    cases=[
        ('PersistenceBoot','DatabaseReady \\/ DatabaseDenied \\/ Connect','(disk="error") ~> wire','Network is healthy even if IndexedDB fails'),
        ('ReferenceFetch','Next','hadFailure ~> (state="loaded")','After one transient failure the provider stays healthy, the editor remains active and backoff elapses'),
        ('RefLabels','Next','(attached /\\ label#title) ~> (label=title)','One rename; page stays open; pending hints and requests are delivered'),
        ('HealthTracking','AcceptActivity \\/ Propagate \\/ Interrupt \\/ Alarm','(track /\\ step="interrupted") ~> (planner /\\ scanned)','Planner RPC and provider recover; health sync keeps running'),
        ('SharedSession','GetSession \\/ Upgrade \\/ Retry','(session="unchecked") ~> (session="missing" \\/ socket="connected")','Authenticated owner follows an uninitialized room URL'),
        ('HistoryAlarm','Schedule \\/ Fire \\/ ProviderOK','(job="due") ~> (job="complete")','Fair scheduler; provider succeeds on this run'),
    ]
    for model,actions,property_,assumption in cases:
        shutil.copy(root/'models'/(model+'.tla'),tmp/(model+'.tla'))
        spec=tmp/'ProgressCheck.tla'
        extra=''
        spec.write_text('---- MODULE ProgressCheck ----\nEXTENDS '+model+'\n'+extra+'Steps == '+actions+'\nBehavior == Init /\\ [][Steps]_vars /\\ WF_vars(Steps)\nResponds == '+property_+'\n====\n')
        cfg.write_text('SPECIFICATION Behavior\nPROPERTY Responds\nCHECK_DEADLOCK FALSE\n')
        run=subprocess.run([args.engine,'-json','-config',str(cfg),str(spec)],text=True,capture_output=True)
        if run.returncode!=0:raise SystemExit(f'{model}: {run.returncode}\n{run.stdout}\n{run.stderr}')
        result=json.loads(run.stdout.strip().splitlines()[-1]);checks.append({'model':model,'assumption':assumption,'status':result['status'],'trace':result.get('trace',[])})
summary={'full_action_graphs':graphs,'fair_progress_checks':checks}
if args.record:(root/'progress.json').write_text(json.dumps(summary,indent=2)+'\n')
print(len(graphs),'action graphs,',sum(len(m['dead_ends']) for m in graphs.values()),'dead-end states;',len(checks),'progress checks')
