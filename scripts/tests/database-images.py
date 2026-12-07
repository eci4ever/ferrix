#!/usr/bin/env python3
"""Initialize, restart and restore isolated database fixtures; never mount production data."""
import argparse,json,os,pathlib,secrets,subprocess,tempfile,time,uuid
parser=argparse.ArgumentParser();parser.add_argument('--engines',default='postgres,mariadb,redis,mongodb');parser.add_argument('--tag',default='20261207');args=parser.parse_args()
prefix='ferrix-db-smoke-'+uuid.uuid4().hex[:12];containers=[];volumes=[]
def run(cmd,**kwargs):return subprocess.run(cmd,check=True,**kwargs)
def out(cmd):return subprocess.check_output(cmd,text=True,stderr=subprocess.DEVNULL).strip()
def exe(name,cmd,**kwargs):return run(['docker','exec',name]+cmd,**kwargs)
def query(name,engine,sql):
 if engine=='postgres':cmd=['sh','-c','export PGPASSWORD="$POSTGRES_PASSWORD"; exec psql -h127.0.0.1 -U ferrix_smoke -d ferrix_smoke -Atc "$1"','sh',sql]
 elif engine=='mariadb':cmd=['sh','-c','export MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; exec mariadb --protocol=tcp -h127.0.0.1 -uroot --default-character-set=utf8mb4 -N -B ferrix_smoke -e "$1"','sh',sql]
 elif engine=='mongodb':cmd=['mongosh','--quiet','ferrix_smoke','--eval',sql]
 else:cmd=['redis-cli']+sql
 return out(['docker','exec',name]+cmd)
def ready(name,engine):
 for _ in range(150):
  try:
   value=query(name,engine,['PING'] if engine=='redis' else ('db.runCommand({ping:1}).ok' if engine=='mongodb' else 'SELECT 1'))
   if value in ('1','PONG'):return
  except subprocess.CalledProcessError:pass
  time.sleep(1)
 raise RuntimeError(engine+' initialization timed out')
with tempfile.TemporaryDirectory(prefix=prefix+'-') as directory:
 path=pathlib.Path(directory);password=secrets.token_hex(24);env=path/'env';env.write_text('POSTGRES_USER=ferrix_smoke\nPOSTGRES_DB=ferrix_smoke\nPOSTGRES_PASSWORD='+password+'\nMARIADB_ROOT_PASSWORD='+password+'\nMARIADB_DATABASE=ferrix_smoke\n');env.chmod(0o600)
 def create(engine,kind,start=True):
  name=prefix+'-'+engine+'-'+kind;volume=name+'-data';target={'postgres':'/var/lib/postgresql/data','mariadb':'/var/lib/mysql','mongodb':'/data/db','redis':'/data'}[engine]
  run(['docker','volume','create','--label','io.ferrix.test='+prefix,volume],stdout=subprocess.DEVNULL);volumes.append(volume)
  memory={'postgres':'384m','mariadb':'512m','mongodb':'768m','redis':'128m'}[engine]
  run(['docker','create','--name',name,'--label','io.ferrix.test='+prefix,'--network','none','--memory',memory,'--cpus','1','--env-file',str(env),'--mount','type=volume,source='+volume+',target='+target,'ferrix-patched/'+engine+':'+args.tag],stdout=subprocess.DEVNULL);containers.append(name)
  if start:run(['docker','start',name],stdout=subprocess.DEVNULL);ready(name,engine)
  return name
 try:
  for engine in args.engines.split(','):
   assert engine in ['postgres','mariadb','redis','mongodb'];print('Testing '+engine,flush=True);name=create(engine,'source')
   if engine in ['postgres','mariadb']:
    query(name,engine,"CREATE TABLE ferrix_probe(id integer PRIMARY KEY,payload varchar(200)); INSERT INTO ferrix_probe VALUES(1,'Ferrix persistence'),(2,'Backup restore works');")
    verify=lambda container:query(container,engine,'SELECT count(*) FROM ferrix_probe')=='2' and query(container,engine,'SELECT payload FROM ferrix_probe WHERE id=2')=='Backup restore works'
   elif engine=='mongodb':
    query(name,engine,'db.ferrix_probe.insertMany([{_id:1,payload:"Ferrix persistence"},{_id:2,payload:"Backup restore works"}])')
    verify=lambda container:query(container,engine,'db.ferrix_probe.countDocuments()')=='2' and query(container,engine,'db.ferrix_probe.findOne({_id:2}).payload')=='Backup restore works'
   else:
    query(name,engine,['SET','ferrix:probe','Backup restore works']);query(name,engine,['SAVE']);verify=lambda container:query(container,engine,['GET','ferrix:probe'])=='Backup restore works'
   assert verify(name);run(['docker','restart','-t','30',name],stdout=subprocess.DEVNULL);ready(name,engine);assert verify(name)
   backup=path/(engine+'.backup');restore=create(engine,'restore',engine!='redis')
   if engine=='redis':
    run(['docker','cp',name+':/data/dump.rdb',str(backup)],stdout=subprocess.DEVNULL);run(['docker','cp',str(backup),restore+':/data/dump.rdb'],stdout=subprocess.DEVNULL);run(['docker','start',restore],stdout=subprocess.DEVNULL);ready(restore,engine)
   else:
    dump={'postgres':['pg_dump','-U','ferrix_smoke','-d','ferrix_smoke','-Fc'],'mariadb':['sh','-c','export MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; exec mariadb-dump -uroot --single-transaction --routines --events --triggers --hex-blob ferrix_smoke'],'mongodb':['mongodump','--db','ferrix_smoke','--archive']}[engine]
    with backup.open('wb') as f:exe(name,dump,stdout=f,stderr=subprocess.DEVNULL)
    load={'postgres':['pg_restore','--exit-on-error','--no-owner','--clean','--if-exists','-U','ferrix_smoke','-d','ferrix_smoke'],'mariadb':['sh','-c','export MYSQL_PWD="$MARIADB_ROOT_PASSWORD"; exec mariadb -uroot ferrix_smoke'],'mongodb':['mongorestore','--archive','--drop']}[engine]
    with backup.open('rb') as f:run(['docker','exec','-i',restore]+load,stdin=f,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
   assert verify(restore);print('PASS '+engine+': initialization, persisted restart, backup and independent restore',flush=True)
   for container in [name,restore]:run(['docker','rm','-f','-v',container],stdout=subprocess.DEVNULL);containers.remove(container)
 finally:
  for name in containers:subprocess.run(['docker','rm','-f','-v',name],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  for volume in volumes:subprocess.run(['docker','volume','rm',volume],stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
