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
test('combined insertion keeps the link, pixel and optional opt-out on one explicit message ID',()=>{
  const c=context();
  const calls=[];
  c.api_=(method,path,data)=>{
    calls.push({method,path,data});
    if(method==='get') return {message:{id:'draft-id',recipient:'test@example.com',company:'Test',subject:'Test'}};
    if(path==='/api/messages') return {pixelHtml:'<img src="https://example.com/i/pixel.gif">',unsubscribeUrl:'https://example.com/u/preference'};
    return {html:'<a href="https://example.com/l/link">Packet</a>'};
  };
  c.CardService={UpdateDraftBodyType:{INSERT_AT_END:'end'}};
  c.draftInsert_=(html,type)=>({html,type});
  const event={gmail:{toRecipients:['test@example.com']},commonEventObject:{parameters:{id:'draft-id',recipient:'test@example.com'},formInputs:{
    linkLabel:{stringInputs:{value:['Packet']}},linkUrl:{stringInputs:{value:['https://example.com/packet']}},includeOptOut:{stringInputs:{value:['yes']}},includePixel:{stringInputs:{value:['yes']}}
  }}};
  const result=c.insertTrackedBlock(event);
  assert.match(result.html,/<a.*Packet<\/a><img/);
  assert.match(result.html,/Email preferences/);
  assert.equal(result.type,'end');
  assert.equal(calls.find(call=>call.path==='/api/messages').data.id,'draft-id');
  assert.equal(calls.find(call=>call.path.endsWith('/links')).path,'/api/messages/draft-id/links');
  event.gmail.toRecipients=['changed@example.com'];
  assert.throws(()=>c.insertTrackedBlock(event),/recipient changed/);
});
test('links-only insertion omits the pixel unless explicitly selected',()=>{
  const c=context();
  c.api_=(method,path)=>{
    if(method==='get') return {message:{company:'Test',subject:'Test'}};
    if(path==='/api/messages') return {pixelHtml:'<img src="https://example.com/i/pixel.gif">',unsubscribeUrl:'https://example.com/u/preference'};
    return {html:'<a href="https://example.com/l/link">Packet</a>'};
  };
  c.CardService={UpdateDraftBodyType:{INSERT_AT_END:'end'}};
  c.draftInsert_=(html)=>html;
  const event={gmail:{toRecipients:['test@example.com']},commonEventObject:{parameters:{id:'draft-id',recipient:'test@example.com'},formInputs:{includeOptOut:{stringInputs:{value:['yes']}}}}};
  const html=c.insertTrackedBlock(event);
  assert.doesNotMatch(html,/<img/);
  assert.match(html,/Email preferences/);
});
test('resuming a prepared draft never creates a new record and rejects sent records',()=>{
  const c=context(); const calls=[];
  let message={id:'same-id',recipient:'test@example.com',status:'prepared',tracking_enabled:1};
  c.api_=(method,path)=>{calls.push({method,path});return {message};};
  c.trackingCard_=result=>result;
  c.notification_=error=>({error});
  c.CardService={newActionResponseBuilder:()=>({setNavigation(value){this.navigation=value;return this;},build(){return this;}}),newNavigation:()=>({pushCard(value){this.card=value;return this;}})};
  const event={gmail:{toRecipients:['test@example.com']},commonEventObject:{parameters:{id:'same-id',recipient:'test@example.com'}}};
  const result=c.resumeTracking(event);
  assert.equal(result.navigation.card.message.id,'same-id');
  assert.deepEqual(calls,[{method:'get',path:'/api/messages/same-id'}]);
  message={...message,status:'active'};
  assert.match(c.resumeTracking(event).error,/no longer available/);
});
