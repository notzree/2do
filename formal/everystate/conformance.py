"""Compare actual browser and queue observations to the implementation model and its intended guarantee."""
import argparse,json,subprocess,tempfile
from pathlib import Path
root=Path(__file__).resolve().parent
p=argparse.ArgumentParser();p.add_argument('--engine',default='everystate');p.add_argument('--record',action='store_true');args=p.parse_args()
checks={'SharedTaskComposer':'KeepNewerDraft','CursorPresence':'ConnectedCursorRemains','RefLabels':'VisibleLabelCurrent','ClassificationDispatch':'NoSiblingRollback'}
results=[]
with tempfile.TemporaryDirectory() as tmp:
    cfg=Path(tmp)/'trace.cfg'
    for model,inv in checks.items():
        for check,expected in [('TypeOK',0),(inv,0)]:
            cfg.write_text('SPECIFICATION Spec\nINVARIANT '+check+'\nCHECK_DEADLOCK FALSE\n')
            hidden=['-hidden','4'] if model=='ClassificationDispatch' else []
            cmd=[args.engine,'conform','-json',*hidden,'-config',str(cfg),'-trace',str(root/'traces'/(model+'.jsonl')),str(root/'models'/(model+'.tla'))]
            res=subprocess.run(cmd,text=True,capture_output=True)
            if res.returncode!=expected:raise SystemExit(f'{model}.{check}: {res.returncode} {res.stdout} {res.stderr}')
            data=json.loads(res.stdout.strip().splitlines()[-1])
            results.append({'model':model,'check':check,'exit':res.returncode,'status':data['status'],'observations':len((root/'traces'/(model+'.jsonl')).read_text().splitlines())})
            print(model,check,data['status'])
if args.record:(root/'conformance.json').write_text(json.dumps(results,indent=2)+'\n')
