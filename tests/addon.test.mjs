import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
const code=readFileSync('addon/Code.gs','utf8');
function context(){const result=vm.createContext({});vm.runInContext(code,result);return result;}
test('compose actions accept one or more To recipients, reject Cc/Bcc, and reject recipient changes',()=>{
  const c=context();
  const one=c.draftRecipients_({gmail:{toRecipients:['Sponsor@Example.com']}});
  assert.equal(one.primary,'sponsor@example.com'); assert.equal(one.count,1);
  const many=c.draftRecipients_({gmail:{toRecipients:['b@example.com','A@example.com','a@example.com']}});
  assert.equal(many.count,2); assert.equal(many.primary,'a@example.com'); assert.equal(many.key,'a@example.com,b@example.com');
  for(const gmail of [{},{toRecipients:['a@example.com'],ccRecipients:['b@example.com']},{toRecipients:['a@example.com'],bccRecipients:['b@example.com']},{toRecipients:['not-an-address']}]) assert.throws(()=>c.draftRecipients_({gmail}));
  assert.throws(()=>c.assertRecipient_({gmail:{toRecipients:['changed@example.com']}},{recipient:'original@example.com'}),/recipients changed/);
  assert.throws(()=>c.assertRecipient_({gmail:{toRecipients:['a@example.com','c@example.com']}},{recipient:'a@example.com',group:'a@example.com,b@example.com'}),/recipients changed/);
  c.assertRecipient_({gmail:{toRecipients:['b@example.com','a@example.com']}},{recipient:'a@example.com',group:'a@example.com,b@example.com'});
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
function insertContext(existing=true){
  const c=context(); const calls=[];
  c.api_=(method,path,data)=>{
    calls.push({method,path,data});
    if(method==='get'&&path==='/api/suppressions') return {suppressions:[]};
    if(method==='get'){
      if(!existing){const error=new Error('Message not found.');error.status=404;throw error;}
      return {message:{id:path.split('/').pop(),recipient:'test@example.com',company:'Test',subject:'Test',status:'prepared',tracking_enabled:1}};
    }
    if(path==='/api/messages') return {message:{id:data.id},pixelHtml:'<img src="https://example.com/i/pixel.gif">',unsubscribeUrl:'https://example.com/u/preference'};
    return {html:'<a href="https://example.com/l/link">Packet</a>'};
  };
  c.CardService={UpdateDraftBodyType:{INSERT_AT_END:'end',IN_PLACE_INSERT:'place'}};
  c.draftInsert_=(html,type)=>({html,type});
  return {c,calls};
}
const insertEvent=(inputs={},to=['test@example.com'],params={id:'draft-id',recipient:'test@example.com'})=>({gmail:{toRecipients:to},commonEventObject:{parameters:params,formInputs:Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,{stringInputs:{value:[v]}}]))}});
const registration=calls=>calls.find(call=>call.method==='post'&&call.path==='/api/messages').data;
test('each insert button adds only its own item on one explicit message ID',()=>{
  const {c,calls}=insertContext();
  const link=c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:'https://example.com/packet'}));
  assert.match(link.html,/Packet<\/a>/); assert.doesNotMatch(link.html,/<img|preferences/i); assert.equal(link.type,'place');
  assert.equal(calls.find(call=>call.path.endsWith('/links')).path,'/api/messages/draft-id/links');
  const pixel=c.insertPixel(insertEvent());
  assert.match(pixel.html,/<img/); assert.doesNotMatch(pixel.html,/<a /); assert.equal(pixel.type,'end');
  const prefs=c.insertOptOut(insertEvent());
  assert.match(prefs.html,/Manage email preferences/); assert.doesNotMatch(prefs.html,/<img/);
  const event=insertEvent({linkLabel:'Packet',linkUrl:'https://example.com/packet'});
  event.gmail.toRecipients=['changed@example.com'];
  assert.throws(()=>c.insertTrackedLink(event),/recipients changed/);
  assert.throws(()=>c.insertPixel(event),/recipients changed/);
});
test('the open-tracking checkbox adds the pixel with the link only when ticked',()=>{
  const {c}=insertContext();
  const both=c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:'example.com/packet',withPixel:'yes'}));
  assert.match(both.html,/Packet<\/a><img/); assert.equal(both.type,'place');
});
test('the first insert registers tracking in one step, with a default label when none is typed',()=>{
  const {c,calls}=insertContext(false);
  c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:'example.com/packet',company:' Harbor Machine Works '}));
  const sent=registration(calls);
  assert.equal(sent.id,'draft-id'); assert.equal(sent.recipient,'test@example.com'); assert.equal(sent.company,'Harbor Machine Works');
  assert.match(sent.subject,/^Email, [A-Z][a-z]{2} \d{1,2}$/);
  const typed=insertContext(false);
  typed.c.insertPixel(insertEvent({subject:'Fall follow-up'}));
  assert.equal(registration(typed.calls).subject,'Fall follow-up');
});
test('a retry on the same card keeps the first registration instead of conflicting with it',()=>{
  const {c,calls}=insertContext(true);
  c.insertPixel(insertEvent({subject:'Changed after a failed insert',company:'Changed'}));
  assert.equal(registration(calls).subject,'Test'); assert.equal(registration(calls).company,'Test');
});
test('link insert adds https:// when the scheme is missing',()=>{
  const {c,calls}=insertContext();
  c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:' sponsor.frc11096.org '}));
  assert.equal(calls.find(call=>call.path.endsWith('/links')).data.destination,'https://sponsor.frc11096.org');
  c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:'http://sponsor.frc11096.org'}));
  assert.equal(calls.filter(call=>call.path.endsWith('/links'))[1].data.destination,'http://sponsor.frc11096.org');
});
test('link insert requires text and destination, and registers nothing when they are missing',()=>{
  const {c,calls}=insertContext(false);
  assert.throws(()=>c.insertTrackedLink(insertEvent()),/link text/);
  assert.throws(()=>c.insertTrackedLink(insertEvent({linkLabel:'Packet'})),/link text/);
  assert.equal(calls.length,0);
});
test('group emails are labelled, check every address against suppressions, and refuse the preferences button',()=>{
  const params={id:'g1',recipient:'a@example.com',group:'a@example.com,b@example.com'};
  const to=['b@example.com','a@example.com'];
  const {c,calls}=insertContext(false);
  c.insertPixel(insertEvent({subject:'Thanks'},to,params));
  assert.equal(registration(calls).subject,'[Group of 2] Thanks'); assert.equal(registration(calls).recipient,'a@example.com');
  assert.throws(()=>c.insertOptOut(insertEvent({},to,params)),/single-recipient/);
  const blocked=insertContext(false); const inner=blocked.c.api_;
  blocked.c.api_=(method,path,data)=>path==='/api/suppressions'?{suppressions:[{recipient:'b@example.com'}]}:inner(method,path,data);
  assert.throws(()=>blocked.c.insertPixel(insertEvent({subject:'Thanks'},to,params)),/do-not-contact/);
  assert.ok(c.isGroupLabel_('[Group of 3] Thanks')); assert.ok(!c.isGroupLabel_('Thanks'));
});
test('continuing an email reuses its record and rejects sent, foreign-recipient or missing records',()=>{
  const {c,calls}=insertContext(true);
  c.insertTrackedLink(insertEvent({target:'earlier-id',linkLabel:'Packet',linkUrl:'example.com'}));
  assert.equal(registration(calls).id,'earlier-id');
  assert.equal(calls.find(call=>call.path.endsWith('/links')).path,'/api/messages/earlier-id/links');
  for(const change of [{status:'active'},{recipient:'someone-else@example.com'},{tracking_enabled:0},{subject:'[Group of 2] Test'}]){
    const stale=insertContext(true); const inner=stale.c.api_;
    stale.c.api_=(method,path,data)=>{const result=inner(method,path,data); if(method==='get') Object.assign(result.message,change); return result;};
    assert.throws(()=>stale.c.insertPixel(insertEvent({target:'earlier-id'})),/no longer available/);
    assert.ok(!stale.calls.some(call=>call.method==='post'));
  }
  assert.throws(()=>insertContext(false).c.insertPixel(insertEvent({target:'gone-id'})),/no longer available/);
  const fresh=insertContext(false);
  fresh.c.insertPixel(insertEvent({target:'new'}));
  assert.equal(registration(fresh.calls).id,'draft-id');
});
