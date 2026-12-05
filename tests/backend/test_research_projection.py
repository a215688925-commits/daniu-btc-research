import ast, pathlib, contextlib, json, unittest, tempfile
from datetime import datetime, timezone, timedelta

ROOT=pathlib.Path(__file__).parent
source=(ROOT/'../../backend/command_center/app.py').read_text(encoding='utf-8')
tree=ast.parse(source)
# Execute selected pure/read-only functions; never import application startup,
# environment loader, monitor, gateways, or observer writes.
names={'read_json','evidence_freshness','v5_view','_last_json_line','phase2_view'}
selected=ast.Module(body=[n for n in tree.body if isinstance(n,ast.FunctionDef) and n.name in names],type_ignores=[])
import pathlib as pl
scope={'Any':object,'datetime':datetime,'timezone':timezone,'pathlib':pl,'json':json,'os':__import__('os')}
exec(compile(selected,'candidate-read-only-functions','exec'),scope)

class EvidenceTests(unittest.TestCase):
 def test_timestamp_semantics(self):
  f=scope['evidence_freshness'];now=datetime.now(timezone.utc)
  self.assertEqual(f(None,180)['status'],'UNKNOWN')
  self.assertEqual(f('2026-10-02T00:00:00',180)['status'],'UNKNOWN')
  self.assertEqual(f((now-timedelta(seconds=181)).isoformat(),180)['status'],'STALE')
  self.assertEqual(f((now-timedelta(seconds=30)).isoformat(),180)['status'],'FRESH')
  self.assertEqual(f((now+timedelta(minutes=5)).isoformat(),180)['status'],'FUTURE_TIMESTAMP')
 def test_actual_snapshot_projection_and_no_writes(self):
  evidence_file=ROOT/'public_research_snapshot.json'
  snap=json.loads(evidence_file.read_text(encoding='utf-8-sig'))['evidence']
  with tempfile.TemporaryDirectory(dir=ROOT) as tmp:
   r=pathlib.Path(tmp);v=r/'v5';p=r/'p2';(v/'derived').mkdir(parents=True,exist_ok=True);(p/'derived').mkdir(parents=True,exist_ok=True)
   files={v/'health.json':snap['raw_health'],v/'AUDIT.json':snap['audit'],v/'state.json':{},v/'derived/summary.json':snap['pfv'],p/'protocol.json':{'experiment_id':snap['p2']['experiment_id']},p/'derived/health.json':snap['p2_health'],p/'derived/summary.json':snap['p2']}
   for path,value in files.items():path.write_text(json.dumps(value),encoding='utf-8')
   (p/'derived/grid.ndjson').write_text(json.dumps({'boundary_utc':'2026-10-02T06:30:00Z','sources':{}})+'\n',encoding='utf-8')
   before={str(x):x.read_bytes() for x in r.rglob('*') if x.is_file()}
   scope.update(V5_ROOT=v,PHASE2_ROOT=p)
   a=scope['v5_view']();b=scope['phase2_view']()
   self.assertEqual(a['b1_samples'],53);self.assertEqual(a['point_metrics']['B2']['complete_24h'],32)
   self.assertEqual(a['checkpoints']['B']['threshold'],60)
   self.assertNotIn('sha256',a['checkpoints']['A'])
   self.assertEqual(b['complete_24h_count'],725);self.assertEqual(b['pending_count'],96)
   self.assertEqual(b['sources']['FREQTRADE_SHADOW_V1']['directional_mature_count'],239)
   self.assertEqual(before,{str(x):x.read_bytes() for x in r.rglob('*') if x.is_file()})

if __name__=='__main__':unittest.main()
