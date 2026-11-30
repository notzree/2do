"""Check that old scheduler behavior and intentionally removed guards produce the expected counterexamples."""
import argparse,json,subprocess,tempfile
from pathlib import Path
root=Path(__file__).resolve().parent
p=argparse.ArgumentParser();p.add_argument('--engine',default='everystate');p.add_argument('--record',action='store_true');args=p.parse_args()
checks=[('WakeEligibility',x) for x in ('WorkoutRearms','OwnerRearms','EarlyWakeRearms')]+[('WorkspaceRetry','RetryDeadlineHonored'),('ReviewedCalendarWake','AcceptedWakeIsPrompt'),('DisconnectRecovery','ClosingCanRetry')]
results=[]
with tempfile.TemporaryDirectory() as tmp:
    d=Path(tmp)
    def run(spec,check,expected,kind, directive="INVARIANT"):
        cfg=d/'check.cfg';cfg.write_text('SPECIFICATION Spec\n'+directive+' '+check+'\nCHECK_DEADLOCK FALSE\n')
        r=subprocess.run([args.engine,'-json','-config',str(cfg),str(spec)],text=True,capture_output=True)
        if r.returncode!=expected:raise SystemExit(f'{spec.stem}.{check}: {r.returncode}\n{r.stdout}\n{r.stderr}')
        data=json.loads(r.stdout.strip().splitlines()[-1])
        results.append(dict(model=spec.stem,check=check,configuration=kind,exit=r.returncode,trace=[s['action'] for s in data.get('trace',[])]))
    for item in json.loads((root/'before-fixes'/'counterexamples.json').read_text()):
        model,check = item['model'],item['check']
        run(root/'before-fixes'/(model+'.tla'),check,12,'pre-fix counterexample')
        run(root/'models'/(model+'.tla'),check,0,'fixed implementation')
    for model,check in checks:
        run(root/'before-repair'/(model+'.tla'),check,12,'prior scheduler')
        run(root/'models'/(model+'.tla'),check,0,'audited scheduler')
    for model, check, directive, failure in [
        ("ClassificationDispatch", "HeldPeerProgress", "PROPERTY", 13),
        ("ClassificationDispatch", "InvalidInputProgress", "PROPERTY", 13),
        ("ClassificationDispatch", "NoSiblingRollback", "INVARIANT", 12),
        ("ClassificationDeadline", "LocalWaitTerminates", "PROPERTY", 13),
        ("ClassificationWake", "ObservedOverdueHasWake", "INVARIANT", 12),
        ("ClassificationPoll", "SlowWhenUnchanged", "INVARIANT", 12),
        ("ClassificationPoll", "BackOffOnError", "INVARIANT", 12),
    ]:
        path = root / "models" / (model + ".tla")
        prior = d / path.name
        prior.write_text(path.read_text().replace("Legacy == FALSE", "Legacy == TRUE"))
        run(prior, check, failure, "prior classification queue", directive)
        run(path, check, 0, "isolated classification attempts", directive)
    model = "ClassificationDispatch"
    legacy = d / (model + ".tla")
    legacy.write_text((root/"models"/legacy.name).read_text().replace("Legacy == FALSE","Legacy == TRUE"))
    cfg = d / "trace.cfg"
    cfg.write_text("SPECIFICATION Spec\nINVARIANT TypeOK\nCHECK_DEADLOCK FALSE\n")
    proc = subprocess.run([args.engine, "conform", "-json", "-hidden", "4", "-config", str(cfg),
                           "-trace", str(root/"traces"/(model+".jsonl")), str(legacy)], capture_output=True, text=True)
    if proc.returncode != 20:
        raise SystemExit("Legacy batch unexpectedly matched the workerd trace: " + proc.stdout + proc.stderr)
    results.append(dict(model=model, check="WorkerDispatchTrace", configuration="prior classification queue",
                        exit=proc.returncode, trace=[]))
    for model,check,old,new in [
        ('TaskGraph','NoTwoCycle','x # y /\\ <<y,x>> \\notin edges','x # y'),
        ('LeaseSettlement','NoStaleCommit','held="sent" /\\ replyGen=gen /\\ replyAttempt=attempt','held="sent" /\\ replyAttempt>0'),
        ('MailCursor','DisabledHasNoQueuedMessage',"epoch' = (\"off\")\n    /\\ pending' = (FALSE)","epoch' = (\"off\")\n    /\\ pending' = pending"),
    ]:
        path=root/'models'/(model+'.tla');s=path.read_text()
        if s.count(old)!=1:raise SystemExit('Unexpected mutation target in '+model)
        dest=d/path.name;dest.write_text(s.replace(old,new))
        run(path,check,0,'original guard');run(dest,check,12,'guard mutation')
if args.record:(root/'controls.json').write_text(json.dumps(results,indent=2)+'\n')
print(len(results),'control verdicts matched')
