import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const code=readFileSync('addon/Code.gs','utf8');
function context(){const result=vm.createContext({});vm.runInContext(code,result);return result;}
test('compose actions bind to exactly one current recipient and reject recipient changes',()=>{
  const c=context();
  assert.equal(c.singleRecipient_({gmail:{toRecipients:['Sponsor@Example.com']}}),'sponsor@example.com');
  for(const gmail of [{},{toRecipients:['a@example.com','b@example.com']},{toRecipients:['a@example.com'],ccRecipients:['b@example.com']},{toRecipients:['a@example.com'],bccRecipients:['b@example.com']}]) assert.throws(()=>c.singleRecipient_({gmail}));
  assert.throws(()=>c.assertRecipient_({gmail:{toRecipients:['changed@example.com']}},'original@example.com'));
});
test('add-on escapes recipient and link labels in Gmail cards',()=>{
  assert.equal(context().escape_('<script>"&\''),'&lt;script&gt;&quot;&amp;&#39;');
});
test('manifest avoids mailbox-wide, standalone send, draft-read and offline scopes',()=>{
  const manifest=JSON.parse(readFileSync('addon/appsscript.json','utf8'));
  assert.ok(manifest.oauthScopes.includes('openid'));
  assert.ok(!manifest.oauthScopes.some(scope=>/gmail\.(readonly|modify|send|compose)$|mail\.google\.com/.test(scope)));
  assert.equal(manifest.addOns.gmail.composeTrigger.draftAccess,'METADATA');
  assert.doesNotMatch(code,/GmailApp\.(sendEmail|getInboxThreads|getDrafts)|users\.messages\.send/);
});
