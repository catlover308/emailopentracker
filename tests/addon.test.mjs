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
function insertContext(){
  const c=context(); const calls=[];
  c.api_=(method,path,data)=>{
    calls.push({method,path,data});
    if(method==='get') return {message:{id:'draft-id',recipient:'test@example.com',company:'Test',subject:'Test'}};
    if(path==='/api/messages') return {pixelHtml:'<img src="https://example.com/i/pixel.gif">',unsubscribeUrl:'https://example.com/u/preference'};
    return {html:'<a href="https://example.com/l/link">Packet</a>'};
  };
  c.CardService={UpdateDraftBodyType:{INSERT_AT_END:'end',IN_PLACE_INSERT:'place'}};
  c.draftInsert_=(html,type)=>({html,type});
  return {c,calls};
}
const insertEvent=(inputs={})=>({gmail:{toRecipients:['test@example.com']},commonEventObject:{parameters:{id:'draft-id',recipient:'test@example.com'},formInputs:Object.fromEntries(Object.entries(inputs).map(([k,v])=>[k,{stringInputs:{value:[v]}}]))}});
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
test('link insert adds https:// when the scheme is missing',()=>{
  const {c,calls}=insertContext();
  c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:' sponsor.frc11096.org '}));
  assert.equal(calls.find(call=>call.path.endsWith('/links')).data.destination,'https://sponsor.frc11096.org');
  c.insertTrackedLink(insertEvent({linkLabel:'Packet',linkUrl:'http://sponsor.frc11096.org'}));
  assert.equal(calls.filter(call=>call.path.endsWith('/links'))[1].data.destination,'http://sponsor.frc11096.org');
});
test('link insert requires text and destination instead of using defaults',()=>{
  const {c}=insertContext();
  assert.throws(()=>c.insertTrackedLink(insertEvent()),/link text/);
  assert.throws(()=>c.insertTrackedLink(insertEvent({linkLabel:'Packet'})),/link text/);
});
test('group emails are labelled, check every address against suppressions, and hide the preferences button',()=>{
  const c=context(); const posts=[]; let suppressed=[];
  c.api_=(method,path,data)=>{
    if(path==='/api/suppressions') return {suppressions:suppressed.map(recipient=>({recipient}))};
    posts.push(data); return {message:{id:'g1',recipient:'a@example.com',subject:data.subject,status:'prepared'}};
  };
  c.trackingCard_=(result,group)=>({result,group});
  c.notification_=error=>({error});
  c.CardService={newActionResponseBuilder:()=>({setNavigation(value){this.navigation=value;return this;},build(){return this;}}),newNavigation:()=>({pushCard(value){this.card=value;return this;}})};
  const event={gmail:{toRecipients:['b@example.com','a@example.com']},commonEventObject:{parameters:{id:'g1',recipient:'a@example.com',group:'a@example.com,b@example.com'},formInputs:{subject:{stringInputs:{value:['Thanks']}}}}};
  const result=c.prepareTracking(event);
  assert.equal(posts[0].subject,'[Group of 2] Thanks'); assert.equal(posts[0].recipient,'a@example.com');
  assert.equal(result.navigation.card.group,'a@example.com,b@example.com');
  suppressed=['b@example.com'];
  assert.match(c.prepareTracking(event).error,/do-not-contact/);
  assert.ok(c.isGroupLabel_('[Group of 3] Thanks')); assert.ok(!c.isGroupLabel_('Thanks'));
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
