import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {transformSync} from 'esbuild';
const js = transformSync(readFileSync('src/core.ts','utf8'),{loader:'ts',format:'esm'}).code;
const {destination} = await import(`data:text/javascript;base64,${Buffer.from(js).toString('base64')}`);
test('wildcard host setting allows any public HTTPS host but keeps the other safety checks',()=>{
  assert.equal(destination('https://news.example.org/a?b=1','*'),'https://news.example.org/a?b=1');
  for (const bad of ['http://example.org/','https://user:pw@example.org/','https://example.org:8443/','https://localhost/','https://127.0.0.1/','https://intranet.local/','javascript:alert(1)','example.org']) {
    assert.throws(()=>destination(bad,'*'),undefined,bad);
  }
  assert.throws(()=>destination('https://news.example.org/','example.com'));
});
