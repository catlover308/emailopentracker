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
test('manifest reads Gmail but cannot send, delete or reach other services',()=>{
  const manifest=JSON.parse(readFileSync('addon/appsscript.json','utf8'));
  assert.ok(manifest.oauthScopes.includes('openid'));
  // Reading sent mail and threads, and rewriting drafts, need these two.
  for (const scope of ['gmail.readonly','gmail.compose']) assert.ok(manifest.oauthScopes.includes(`https://www.googleapis.com/auth/${scope}`));
  assert.ok(!manifest.oauthScopes.some(scope=>/gmail\.(modify|send|insert|settings)|mail\.google\.com|drive|spreadsheets/.test(scope)));
  assert.equal(manifest.addOns.gmail.composeTrigger.draftAccess,'METADATA');
  assert.deepEqual(manifest.urlFetchWhitelist,['https://outreach.frc11096.org/']);
  // gmail.compose could send a draft. The code never does, and never deletes.
  assert.doesNotMatch(code,/GmailApp\.|\.send\(|Drafts\.send|Messages\.(send|insert|trash|delete|modify)|Threads\.(trash|delete|modify)|Drafts\.(delete|create)/);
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

/* ---------- Gmail sync and draft tracking ---------- */
const signed=buffer=>Array.from(buffer,b=>b>127?b-256:b);
const unsigned=bytes=>Buffer.from(bytes.map(b=>b&255));
function gmailContext(){
  const c=context();
  c.Utilities={
    Charset:{UTF_8:'UTF-8'},
    base64Decode:text=>signed(Buffer.from(text,'base64')),
    base64DecodeWebSafe:text=>signed(Buffer.from(text,'base64url')),
    base64Encode:(text,charset)=>Buffer.from(text,'utf8').toString('base64'),
    base64EncodeWebSafe:bytes=>unsigned(bytes).toString('base64url'),
    newBlob:bytes=>({getDataAsString:charset=>unsigned(bytes).toString(/utf-?8/i.test(charset||'UTF-8')?'utf8':'latin1')}),
    getUuid:()=>'00000000-0000-4000-8000-000000000001'
  };
  return c;
}
const qp=text=>Buffer.from(text,'utf8').toString('latin1').replace(/[=\x80-\xff]/g,ch=>'='+ch.charCodeAt(0).toString(16).toUpperCase().padStart(2,'0')).replace(/(.{70})/g,'$1=\r\n');
const html='<div dir="ltr">Hi é 🙂, see <a href="https://example.com/packet?a=1&amp;b=2" target="_blank">our <b>packet</b></a>, '+
  '<a href="http://example.com/tiers">http://example.com/tiers</a>, <a href="https://unapproved.example/x">elsewhere</a> and <a href="mailto:a@example.com">mail</a>.</div>';
const attachment=Buffer.from([0,255,1,254,128,127,10,13]).toString('base64');
const makeRaw=html=>['To: Sponsor <sponsor@example.com>','Subject: =?UTF-8?B?'+Buffer.from('Sponsorship — 2027','utf8').toString('base64')+'?=','MIME-Version: 1.0','Content-Type: multipart/mixed; boundary="mix"','',
  '--mix','Content-Type: multipart/alternative; boundary="alt"','',
  '--alt','Content-Type: text/plain; charset="UTF-8"','Content-Transfer-Encoding: quoted-printable','',qp('Hi é, see our packet <https://example.com/packet>'),
  '--alt','Content-Type: text/html; charset="UTF-8"','Content-Transfer-Encoding: quoted-printable','',qp(html),
  '--alt--','',
  '--mix','Content-Type: application/octet-stream; name="a.bin"','Content-Disposition: attachment; filename="a.bin"','Content-Transfer-Encoding: base64','',attachment,
  '--mix--',''].join('\r\n');
const rawDraft=makeRaw(html);
function draftWorld(c,{raw=rawDraft}={}){
  const calls=[];let updated=null;
  c.api_=(method,path,data)=>{
    calls.push({method,path,data});
    if(path==='/api/me') return {trackingOrigin:'https://sponsor.frc11096.org'};
    if(path==='/api/messages') return {message:{id:'m1'},pixelHtml:'<img src="https://sponsor.frc11096.org/i/p.gif">'};
    if(path.endsWith('/links')){
      if(data.destination.includes('unapproved')){const e=new Error('Not approved');e.status=400;throw e;}
      return {trackedUrl:'https://sponsor.frc11096.org/l/'+encodeURIComponent(data.label)};
    }
    throw new Error('unexpected '+path);
  };
  c.Gmail={Users:{Drafts:{
    get:(user,id,options)=>({id,message:{threadId:'t9',raw:Buffer.from(raw,'latin1').toString('base64url')}}),
    update:(resource,user,id)=>{updated=resource;return resource;}
  }}};
  return {calls,result:()=>updated};
}
test('tracking a whole draft rewrites web links, adds the pixel and keeps everything else',()=>{
  const c=gmailContext(); const world=draftWorld(c);
  const counts=c.trackDraft_('d1');
  assert.deepEqual({...counts},{tracked:2,skipped:1});
  const out=Buffer.from(world.result().message.raw,'base64url').toString('latin1');
  assert.equal(world.result().message.threadId,'t9');
  const htmlPart=/Content-Type: text\/html; charset="UTF-8"\r\nContent-Transfer-Encoding: base64\r\n\r\n([\s\S]*?)\r\n--alt--/.exec(out);
  assert.ok(htmlPart,'HTML part re-encoded as base64');
  assert.ok(htmlPart[1].split('\r\n').every(line=>line.length<=76));
  const rewritten=Buffer.from(htmlPart[1].replace(/\s/g,''),'base64').toString('utf8');
  assert.match(rewritten,/Hi é 🙂/);
  assert.match(rewritten,/<a href="https:\/\/sponsor\.frc11096\.org\/l\/our%20packet" target="_blank">our <b>packet<\/b><\/a>/);
  assert.match(rewritten,/l\/Link%20to%20example\.com">http:\/\/example\.com\/tiers<\/a>/,'a URL label becomes the site name');
  assert.match(rewritten,/href="https:\/\/unapproved\.example\/x">elsewhere/);
  assert.match(rewritten,/href="mailto:a@example\.com"/);
  assert.ok(rewritten.endsWith('<img src="https://sponsor.frc11096.org/i/p.gif">'));
  // Plain-text part, attachment and headers are untouched byte for byte.
  assert.ok(out.includes(qp('Hi é, see our packet <https://example.com/packet>')));
  assert.ok(out.includes(attachment));
  assert.ok(out.startsWith('To: Sponsor <sponsor@example.com>\r\n'));
  const links=world.calls.filter(call=>call.path.endsWith('/links')).map(call=>call.data);
  assert.deepEqual(links.map(l=>l.destination),['https://example.com/packet?a=1&b=2','https://example.com/tiers','https://unapproved.example/x']);
  assert.equal(world.calls.find(call=>call.path==='/api/messages').data.subject,'Sponsorship — 2027');
});
test('a draft that is already tracked, plain text, or has Cc is refused',()=>{
  let c=gmailContext(); draftWorld(c,{raw:makeRaw(html.replace('example.com/packet?a=1','sponsor.frc11096.org/l/abc?a=1'))});
  assert.throws(()=>c.trackDraft_('d1'),/already has tracking/);
  c=gmailContext(); draftWorld(c,{raw:'To: a@example.com\r\nContent-Type: text/plain\r\n\r\nHello'});
  assert.throws(()=>c.trackDraft_('d1'),/plain text/);
  c=gmailContext(); draftWorld(c,{raw:'To: a@example.com\r\nCc: b@example.com\r\nContent-Type: text/html\r\n\r\n<p>Hi</p>'});
  assert.throws(()=>c.trackDraft_('d1'),/Cc and Bcc/);
});
test('replies, automatic replies, bounces and teammates are told apart by headers',()=>{
  const c=context();
  const kind=headers=>{const r=c.classifyReply_(headers,'frc11096.org');return r&&{...r};};
  assert.deepEqual(kind({from:'Pat <pat@example.com>',subject:'Re: Sponsorship'}),{kind:'replied'});
  assert.deepEqual(kind({from:'pat@example.com',subject:'Automatic reply: Sponsorship'}),{kind:'auto_reply'});
  assert.deepEqual(kind({from:'pat@example.com',subject:'Re: Sponsorship','auto-submitted':'auto-replied'}),{kind:'auto_reply'});
  assert.deepEqual(kind({from:'pat@example.com',subject:'Re: Sponsorship','auto-submitted':'no'}),{kind:'replied'});
  assert.deepEqual(kind({from:'pat@example.com',subject:'Out of Office'}),{kind:'auto_reply'});
  assert.deepEqual(kind({from:'pat@example.com',subject:'Re: x',precedence:'auto_reply'}),{kind:'auto_reply'});
  assert.deepEqual(kind({from:'Mail Delivery Subsystem <mailer-daemon@googlemail.com>',subject:'Delivery Status Notification (Failure)','x-failed-recipients':'Gone@Example.com'}),{kind:'bounce',address:'gone@example.com'});
  assert.deepEqual(kind({from:'postmaster@example.com',subject:'Undeliverable: Sponsorship','content-type':'multipart/report; report-type=delivery-status'}),{kind:'bounce'});
  assert.deepEqual(kind({from:'mailer-daemon@googlemail.com',subject:'Delivery Status Notification (Delay)'}),{kind:'delayed'});
  assert.equal(kind({from:'Alex <alex@frc11096.org>',subject:'Re: Sponsorship'}),null);
});
test('Gmail sync finds the sent email by its tracking path and reports thread events',()=>{
  const c=gmailContext(); const reports=[];
  const html=Buffer.from('<p>Hi</p><img src="https://sponsor.frc11096.org/i/tok.gif">','utf8').toString('base64url');
  c.api_=(method,path,data)=>{
    if(path==='/api/gmail/sync') return {domain:'frc11096.org',records:[
      {id:'r1',recipient:'pat@example.com',status:'prepared',created_at:1000000,sent_at:null,thread_id:null,markers:['/i/tok.gif']},
      {id:'r2',recipient:'sam@example.com',status:'prepared',created_at:1000000,sent_at:null,thread_id:null,markers:['/i/other.gif']}]};
    reports.push({path,data}); return {ok:true,status:data.events&&data.events.some(e=>e.kind==='replied')?'replied':'active'};
  };
  const queries=[];
  c.Gmail={Users:{
    Messages:{list:(user,o)=>{queries.push(o.q);return {messages:[{id:'s1'}]};},
      get:()=>({id:'s1',threadId:'abc123',internalDate:'2000000',payload:{mimeType:'multipart/alternative',parts:[{mimeType:'text/html',headers:[{name:'Content-Type',value:'text/html; charset=UTF-8'}],body:{data:html}}]}})},
    Threads:{get:(user,id)=>({messages:[
      {id:'s1',internalDate:'2000000',labelIds:['SENT'],payload:{headers:[{name:'From',value:'me@frc11096.org'}]}},
      {id:'x1',internalDate:'2500000',labelIds:['INBOX'],payload:{headers:[{name:'From',value:'pat@example.com'},{name:'Subject',value:'Automatic reply: hi'}]}},
      {id:'x2',internalDate:'3000000',labelIds:['INBOX'],payload:{headers:[{name:'From',value:'Pat <pat@example.com>'},{name:'Subject',value:'Re: hi'}]}}]})}
  }};
  const found=c.syncGmail_(Date.now()+10000);
  assert.deepEqual({...found},{sent:1,replied:1,other:1});
  assert.equal(queries[0],'in:sent to:pat@example.com after:-2600');
  assert.equal(reports.length,1,'the email without a matching marker is not reported');
  assert.equal(reports[0].path,'/api/messages/r1/gmail');
  assert.deepEqual(JSON.parse(JSON.stringify(reports[0].data)),{sent:{at:2000000,thread_id:'abc123'},events:[{kind:'auto_reply',at:2500000,ref:'x1'},{kind:'replied',at:3000000,ref:'x2'}]});
});
