import json
import sys
config=json.loads(sys.stdin.readline())
print(json.dumps(dict(type='state',state='ready')),flush=True)
for line in sys.stdin:
    if json.loads(line).get('type')=='stop':break
print(json.dumps(dict(type='state',state='stopped')),flush=True)
