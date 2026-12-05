"""Run synthetic offline tests only; no accounts or historical replay."""
from pathlib import Path
import json,os,subprocess,sys
r=Path(__file__).resolve().parents[1]
(r/'artifacts').mkdir(exist_ok=True)
jobs=[('protection','tests/unit',['src'],['test_protection_projection_candidate']),('policy','tests/research',['research/segmented_reset'],['test_reset_policy']),('strategy','tests/research',['research/structure_pullback'],['test_causal_interfaces','test_spot_evaluation'])]
rows=[]
for label,folder,paths,mods in jobs:
 env=os.environ.copy();env['PYTHONPATH']=os.pathsep.join(str(r/p) for p in paths)
 p=subprocess.run([sys.executable,'-B','-m','unittest','-v',*mods],cwd=r/folder,env=env,capture_output=True,text=True,timeout=30)
 (r/'artifacts'/(label+'.txt')).write_text(p.stdout+p.stderr,encoding='utf-8')
 rows.append({'suite':label,'exit_code':p.returncode})
print(json.dumps({'status':'PASS' if all(x['exit_code']==0 for x in rows) else 'FAIL','suites':rows,'live_account_requests':0,'historical_evaluations':0}))
sys.exit(0 if all(x['exit_code']==0 for x in rows) else 2)
