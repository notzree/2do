"""After npm run build, launch isolated local Workers, run the browser and shut them down."""
import json, os, shutil, subprocess, tempfile, time, urllib.request
from pathlib import Path
root=Path(__file__).resolve().parents[3]
with tempfile.TemporaryDirectory() as tmp:
    t=Path(tmp); api=t/'api'; web=t/'web'; api.mkdir(); web.mkdir()
    src=root/'apps/api/dist/2do_api'; shutil.copy(src/'index.js',api/'index.js');shutil.copytree(src/'assets',api/'assets')
    built=json.loads((src/'wrangler.json').read_text())
    config={k:built[k] for k in ('name','main','compatibility_date','compatibility_flags','rules','durable_objects','migrations','no_bundle')}
    config['r2_buckets']=[{'binding':'NOTEBOOK_IMAGES','bucket_name':'audit-local'}]
    config['vars']={'LOCAL_PLANNER':'enabled','ACCESS_AUD':'','ACCESS_ISSUER':'','GOOGLE_CONNECTOR_ORIGIN':'http://localhost:18784'}
    (api/'wrangler.json').write_text(json.dumps(config))
    src=root/'apps/web/.cloudflare/output/v1/workers/default';shutil.copy(src/'bundle/index.js',web/'index.js')
    (web/'wrangler.json').write_text(json.dumps({'name':'2do-web','main':'index.js','compatibility_date':'2026-11-17','services':[{'binding':'API','service':'2do-api'}],'vars':{'API_DEV_URL':''},'assets':{'binding':'ASSETS','directory':str(src/'assets'),'not_found_handling':'single-page-application','run_worker_first':['/api','/api/*']}}))
    with (t/'workerd.log').open('w') as output:
        proc=subprocess.Popen([str(root/'node_modules/.bin/wrangler'),'dev','--config',str(web/'wrangler.json'),'--config',str(api/'wrangler.json'),'--port','18784','--inspector-port','19784','--persist-to',str(t/'state')],cwd=t,stdout=output,stderr=subprocess.STDOUT)
        try:
            for _ in range(100):
                if proc.poll() is not None: raise RuntimeError((t/'workerd.log').read_text()[-2000:])
                try:
                    with urllib.request.urlopen('http://localhost:18784/api/health',timeout=1) as r:
                        if r.status==200: break
                except OSError: time.sleep(.2)
            else: raise RuntimeError('Workers failed to start')
            subprocess.run(['node',str(Path(__file__).with_name('browser.mjs'))],check=True,timeout=120)
        finally:
            proc.terminate()
            proc.wait(timeout=15)
