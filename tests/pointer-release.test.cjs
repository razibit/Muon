const {test}=require('node:test');
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const path=require('node:path');

test('drag releases at the current cursor, including after interruption',()=>{
 const script=String.raw`
import sys
sys.path.insert(0,sys.argv[1])
from pointer import perform_drag
class Mouse:
 def __init__(self): self.position=(0,0);self.events=[]
 def press(self,coords): self.position=coords;self.events.append(('press',coords))
 def move(self,coords): self.position=coords;self.events.append(('move',coords))
 def release(self,coords): self.events.append(('release',coords))
points=[{'x':1,'y':2},{'x':3,'y':4},{'x':5,'y':6}]
coord=lambda p:(p['x'],p['y'])
m=Mouse();perform_drag(m,points,coord,lambda:None,lambda:m.position,lambda _:None)
assert m.events[-1]==('release',(5,6)),m.events
m=Mouse();calls=[0]
def interrupted():
 calls[0]+=1
 if calls[0]==2:raise RuntimeError('interrupted')
try:perform_drag(m,points,coord,interrupted,lambda:m.position,lambda _:None)
except RuntimeError:pass
else:raise AssertionError('interruption was not propagated')
assert m.events[-1]==('release',(3,4)),m.events
`;
 const result=spawnSync('python',['-c',script,path.resolve(__dirname,'../python')],{encoding:'utf8',windowsHide:true,timeout:15000});
 assert.equal(result.status,0,result.stderr||result.error?.message);
});
