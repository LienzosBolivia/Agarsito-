import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const code=readFileSync(new URL('../selection-mask.js',import.meta.url),'utf8');
const {clipSelection,restrictExclusion,choosePromptMask}=await import('data:text/javascript;base64,'+Buffer.from(code).toString('base64'));
const alpha=new Uint8Array([255,255,255,255,255,255,255,255]);
const area=new Uint8Array([0,0,0,255,0,0,0,0]);
assert.deepEqual([...clipSelection(alpha,4,2,area,2,1)],[255,255,0,0,255,255,0,0]);
assert.deepEqual([...clipSelection(alpha,4,2,new Uint8Array(8),2,1)],Array(8).fill(0));
assert.deepEqual([...clipSelection(alpha,4,2)], [...alpha]);
const prior=new Uint8Array([255,0,255,255]);
const excluded=restrictExclusion(new Uint8Array([255,255,255,255]),prior,2,2,{x:1,y:1});
assert.deepEqual([...excluded],[255,0,255,0]);
assert.deepEqual([...prior],[255,0,255,255]);
// High-scoring candidate includes the negative point; lower candidate obeys it.
assert.equal(choosePromptMask(new Uint8Array([1,1,1,0]),[.95,.8],2,1,[{x:0,y:0,label:1},{x:1,y:0,label:0}]),1);
console.log('OK: límites de área, escalado, área vacía, exclusión sin crecimiento y prioridad de puntos negativos.');
