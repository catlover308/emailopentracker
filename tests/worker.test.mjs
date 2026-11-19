import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare, convertV4MiniflareOptions} from 'miniflare';
import {generateKeyPair, exportJWK, SignJWT} from 'jose';

let mf, db, privateKey;
const origin = 'http://localhost:8787';
const webhookSecret = 'test-only-webhook-bearer-012345678901234567890';
before(async () => {
  const pair = await generateKeyPair('RS256');
  privateKey = pair.privateKey;
  const jwk = {...await exportJWK(pair.publicKey), kid:'test-key', alg:'RS256', use:'sig'};
  mf = new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'dist/worker.js',compatibilityDate:'2026-10-26',compatibilityFlags:['nodejs_compat'],
    outboundService: async request => {
      assert.ok(['https://www.googleapis.com/oauth2/v3/certs','https://test-team.cloudflareaccess.com/cdn-cgi/access/certs'].includes(request.url), 'Tests must not make live outbound requests');
      return Response.json({keys:[jwk]});
    },
    d1Databases:['DB'],bindings:{APP_ENV:'development',PUBLIC_ORIGIN:origin,ALLOWED_DOMAIN:'frc11096.org',SMTP2GO_WEBHOOK_SECRET:webhookSecret,
      GOOGLE_ADDON_AUDIENCE:'test-addon-client',ACCESS_TEAM_DOMAIN:'test-team.cloudflareaccess.com',ACCESS_AUD:'test-access-app',
      ALLOWED_SENDERS:'brycel@frc11096.org',TRACKED_LINK_HOSTS:'example.com,sponsor.frc11096.org'}}));
  db = await mf.getD1Database('DB');
  for (const file of ['0001_initial','0002_team_members','0003_api_tokens','0004_roles_settings','0005_gmail_sync']) {
    const sql = await readFile(`migrations/${file}.sql`,'utf8');
    for (const statement of sql.split(';').filter(s => s.trim())) await db.prepare(statement).run();
  }
});
after(async () => { if (mf) await mf.dispose(); });
// Requests look like a person's mail client on a home network unless a test says otherwise.
const browser='Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
async function request(path, method='GET', body, extra={}, cf={asn:7922}) {
  return mf.dispatchFetch(origin+path,{method,redirect:'manual',cf,headers:{'Content-Type':'application/json',Origin:origin,'X-Outreach-Action':'1','user-agent':browser,...extra},body:body===undefined?undefined:JSON.stringify(body)});
}
async function create(overrides={}) {
  const body={id:crypto.randomUUID(),recipient:'contact@example.com',company:'Fictional test sponsor',subject:'Test only',...overrides};
  const response=await request('/api/messages','POST',body);
  assert.equal(response.status,201,await response.clone().text());
  return response.json();
}
// Marks an email sent ten minutes ago, so signals right after it are past the
// 3-minute sending window (which has its own test).
async function markSent(id) {
  const response = await request(`/api/messages/${id}`,'PATCH',{status:'active'});
  await db.prepare('UPDATE messages SET sent_at=sent_at-600000 WHERE id=?').bind(id).run();
  return response;
}
const detail = async id => (await request(`/api/messages/${id}`)).json();
const pixelPath = result => new URL(result.pixelHtml.match(/src="([^"]+)/)[1]).pathname;
async function flush() {
  // Miniflare dispatchFetch drains waitUntil promises before resolving its proxy.
  // A DB read also crosses the runtime boundary after the signal dispatch.
  await db.prepare('SELECT COUNT(*) AS count FROM events').first();
}

test('production and non-loopback hosts fail closed without verified identity',async()=>{
  const response=await mf.dispatchFetch('https://outreach.frc11096.org/api/messages');
  assert.equal(response.status,401);
  const spoof=await mf.dispatchFetch('https://outreach.frc11096.org/api/messages',{headers:{'Cf-Access-Authenticated-User-Email':'admin@frc11096.org'}});
  assert.equal(spoof.status,401);
  const root = await mf.dispatchFetch('https://outreach.frc11096.org/', {redirect:'manual'});
  assert.equal(root.status,302);
  assert.equal(root.headers.get('location'),'/team/');
  assert.equal((await mf.dispatchFetch('https://outreach.frc11096.org/team/')).status,401);
});
test('Google add-on identity checks signature, audience, issuer, domain, verification and expiry',async()=>{
  const claims={email:'brycel@frc11096.org',email_verified:true,hd:'frc11096.org',sub:'test-user'};
  async function token(changes={},audience='test-addon-client',issuer='https://accounts.google.com',expiry='1h') {
    return new SignJWT({...claims,...changes}).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer(issuer).setAudience(audience).setIssuedAt().setExpirationTime(expiry).sign(privateKey);
  }
  const authenticate=async jwt => mf.dispatchFetch('https://outreach.frc11096.org/api/me',{headers:{Authorization:`Bearer ${jwt}`}});
  const valid=await token();
  assert.equal((await authenticate(valid)).status,200);
  for(const jwt of [await token({},'wrong-client'),await token({},undefined,'https://evil.example'),await token({hd:'evil.example'}),await token({email:'user@evil.example'}),await token({email:'unapproved@frc11096.org'}),await token({email_verified:false}),await token({},undefined,undefined,'-1h')]) assert.equal((await authenticate(jwt)).status,401);
  const noExpiry=await new SignJWT(claims).setProtectedHeader({alg:'RS256',kid:'test-key'}).setIssuer('https://accounts.google.com').setAudience('test-addon-client').setIssuedAt().sign(privateKey);
  assert.equal((await authenticate(noExpiry)).status,401);
  const parts=valid.split('.');
  parts[1]=Buffer.from(JSON.stringify({...claims,email:'attacker@frc11096.org',aud:'test-addon-client',iss:'https://accounts.google.com',exp:9999999999})).toString('base64url');
  assert.equal((await authenticate(parts.join('.'))).status,401);
});
test('dashboard Access cookie requires a signed JWT for the configured application',async()=>{
  const jwt=await new SignJWT({email:'brycel@frc11096.org'}).setProtectedHeader({alg:'RS256',kid:'test-key'})
    .setIssuer('https://test-team.cloudflareaccess.com').setAudience('test-access-app').setIssuedAt().setExpirationTime('1h').sign(privateKey);
  const response=await mf.dispatchFetch('https://outreach.frc11096.org/api/me',{headers:{cookie:`CF_Authorization=${jwt}`}});
  assert.equal(response.status,200);
  assert.equal((await response.json()).local,false);
});
test('local session is explicit and no send endpoint exists',async()=>{
  const me=await (await request('/api/me')).json();
  assert.equal(me.local,true);
  assert.equal(me.email,'preview@frc11096.org');
  assert.equal((await request('/api/send','POST',{})).status,404);
});
test('cookie-style API mutations require same-origin CSRF headers',async()=>{
  assert.equal((await request('/api/messages','POST',{}, {'X-Outreach-Action':'','Origin':'https://evil.example'})).status,403);
});
test('registration is idempotent, rejects mismatched reuse, and hides public tokens in lists',async()=>{
  const input={id:crypto.randomUUID(),recipient:'idempotency@example.com',company:'Example',subject:'Test'};
  const first=await create(input), second=await create(input);
  assert.equal(first.pixelHtml,second.pixelHtml);
  assert.equal((await request('/api/messages','POST',{...input,recipient:'other@example.com'})).status,409);
  const listing=await (await request('/api/messages')).json();
  assert.equal('pixel_token' in listing.messages[0],false);
  assert.equal('unsubscribe_token' in listing.messages[0],false);
});
test('invalid addresses, header injection, and oversized streaming bodies are rejected',async()=>{
  for(const recipient of ['a@example.com,b@example.com','x\r\nBcc:evil@example.com','bad']) {
    assert.equal((await request('/api/messages','POST',{id:crypto.randomUUID(),recipient,subject:'Test'})).status,400);
  }
  assert.equal((await request('/api/messages','POST',{padding:'x'.repeat(40000)})).status,413);
  assert.equal((await mf.dispatchFetch(origin+'/api/messages',{method:'POST',headers:{Origin:origin,'X-Outreach-Action':'1','Content-Type':'text/plain'},body:'{}'})).status,415);
});
test('pixel is transparent GIF, uncached; prepared loads and HEAD do not count as opens',async()=>{
  const message=await create();
  const path=pixelPath(message);
  const head=await request(path,'HEAD');
  assert.equal(head.status,200);
  assert.equal((await head.arrayBuffer()).byteLength,0);
  const image=await request(path);
  assert.equal(image.headers.get('content-type'),'image/gif');
  assert.match(image.headers.get('cache-control'),/no-store/);
  assert.equal(new TextDecoder().decode((await image.arrayBuffer()).slice(0,6)),'GIF89a');
  await flush();
  const result=await detail(message.message.id);
  assert.equal(result.message.opens,0);
  assert.equal(result.events.length,1);
  assert.equal(result.events[0].confidence,'preview');
});
test('activation separates proxies and known scanners; repeated minute signals deduplicate',async()=>{
  const message=await create(); const id=message.message.id; const path=pixelPath(message);
  assert.equal((await markSent(id)).status,200);
  await request(path,'GET',undefined,{'user-agent':'GoogleImageProxy'},{asn:15169});
  await request(path,'GET',undefined,{'user-agent':'GoogleImageProxy'},{asn:15169});
  await request(path,'GET',undefined,{'user-agent':'Proofpoint scanner'});
  await flush();
  const result=await detail(id);
  assert.equal(result.message.opens,1);
  assert.equal(result.message.automated,1);
  assert.equal(result.events.filter(e=>e.kind==='marked_sent').length,1);
  assert.ok(result.events.every(e=>!('ip' in e)&&!('user_agent' in e)));
});
test('open classification uses network and headers, keeps only a reason',async()=>{
  const cases=[
    [{'user-agent':'Mozilla/5.0 (via ggpht.com GoogleImageProxy)'},{asn:16509},'Claims to be a mail image proxy'],
    [{'user-agent':browser,accept:'image/*'},{asn:14061},'server network (DigitalOcean)'],
    [{'user-agent':'Mozilla/5.0'},{asn:7922},'Apple Mail Privacy Protection'],
    [{'user-agent':browser},{asn:714},'Apple Mail Privacy Protection'],
    [{'user-agent':'Go-http-client/1.1'},{asn:7922},'Known scanner'],
    [{'user-agent':''},{asn:7922},'No browser'],
    [{'user-agent':browser,accept:'text/html'},{asn:7922},'Did not ask for an image'],
    [{'user-agent':browser},{asn:7922,verifiedBotCategory:'Security'},'Verified bot'],
  ];
  for (const [headers,cf,reason] of cases) {
    const m=await create({recipient:'classify@example.com'}); await markSent(m.message.id);
    await mf.dispatchFetch(origin+pixelPath(m),{headers,cf}); await flush();
    const r=await detail(m.message.id); const open=r.events.find(e=>e.kind==='open');
    assert.equal(r.message.opens,0,reason); assert.equal(open.confidence,'automated',reason); assert.ok(open.detail.includes(reason),`${reason}: ${open.detail}`);
    // Only the class and a fixed reason are stored: no network number, no user agent.
    assert.ok(!JSON.stringify(r).includes(String(cf.asn)) || reason.includes('server network'));
    if (headers['user-agent']) assert.ok(!JSON.stringify(r).includes(headers['user-agent']));
  }
  // Genuine Gmail proxy and a residential mail client still count.
  for (const [headers,cf,expected] of [[{'user-agent':'Mozilla/5.0 (via ggpht.com GoogleImageProxy)'},{asn:15169},'proxy'],[{'user-agent':browser,accept:'image/webp,*/*'},{asn:7922},'unverified']]) {
    const m=await create({recipient:'classify@example.com'}); await markSent(m.message.id);
    await mf.dispatchFetch(origin+pixelPath(m),{headers,cf}); await flush();
    const r=await detail(m.message.id);
    assert.equal(r.message.opens,1); assert.equal(r.events.find(e=>e.kind==='open').confidence,expected);
  }
});
test('pixel and links requested together are reclassified as a scanner',async()=>{
  const message=await create({recipient:'burst@example.com'}); const id=message.message.id;
  const a=await (await request(`/api/messages/${id}/links`,'POST',{label:'Packet',destination:'https://example.com/packet'})).json();
  const b=await (await request(`/api/messages/${id}/links`,'POST',{label:'Tiers',destination:'https://example.com/tiers'})).json();
  await markSent(id);
  const headers={'user-agent':browser,accept:'image/*'};
  const cf={asn:7922};
  await mf.dispatchFetch(origin+pixelPath(message),{headers,cf});
  await mf.dispatchFetch(a.trackedUrl.replace(/^https:\/\/[^/]+/,origin),{headers,cf,redirect:'manual'});
  await mf.dispatchFetch(b.trackedUrl.replace(/^https:\/\/[^/]+/,origin),{headers,cf,redirect:'manual'});
  await flush();
  const result=await detail(id);
  assert.equal(result.message.opens,0); assert.equal(result.message.clicks,0); assert.equal(result.message.automated,3);
  assert.ok(result.events.filter(e=>['open','click'].includes(e.kind)).every(e=>/scanner pattern/.test(e.detail)));
  // One person opening and clicking a single link moments later is not a burst on its own target.
  const solo=await create({recipient:'burst@example.com'});
  await markSent(solo.message.id);
  await mf.dispatchFetch(origin+pixelPath(solo),{headers,cf}); await mf.dispatchFetch(origin+pixelPath(solo),{headers,cf}); await flush();
  assert.equal((await detail(solo.message.id)).message.opens,1);
});
test('SMTP2GO open events are classified from the forwarded user agent',async()=>{
  const headers={Authorization:`Bearer ${webhookSecret}`};
  const body={event:'open',time:new Date().toISOString(),email_id:'classify-provider',from_address:'brycel@frc11096.org',rcpt:'provider-open@example.com',subject:'Open',id:'open-1','user-agent':'Mozilla/5.0'};
  assert.equal((await request('/webhooks/smtp2go','POST',body,headers)).status,200);
  const row=await db.prepare('SELECT id FROM messages WHERE provider_id=?').bind(body.email_id).first();
  const event=(await detail(row.id)).events[0];
  assert.equal(event.confidence,'automated'); assert.match(event.detail,/Reported by SMTP2GO: open\. Apple Mail Privacy Protection/);
});
test('the signed-in identity reports which build is running',async()=>{
  const me=await (await request('/api/me')).json();
  // Tests run without npm run deploy's commit or Cloudflare's version binding.
  assert.deepEqual(me.build,{commit:null,version:null,deployedAt:null});
});
test('signals in the first 3 minutes after sending are flagged and not counted',async()=>{
  const message=await create({recipient:'window@example.com'}); const id=message.message.id;
  await request(`/api/messages/${id}`,'PATCH',{status:'active'});
  await request(pixelPath(message)); await flush();
  const result=await detail(id);
  assert.equal(result.message.opens,0); assert.equal(result.message.automated,1);
  assert.match(result.events.find(e=>e.kind==='open').detail,/Within 3 minutes of sending/);
});
test('Gmail reports: sending found later restores held requests, replies and bounces are recorded',async()=>{
  const gmail=(id,body)=>request(`/api/messages/${id}/gmail`,'POST',body);
  // Opened before the add-on noticed it was sent, 10 minutes after it really went out.
  const late=await create({recipient:'late@example.com'}); const id=late.message.id;
  const link=await (await request(`/api/messages/${id}/links`,'POST',{label:'Packet',destination:'https://example.com/packet'})).json();
  await request(pixelPath(late)); await flush();
  assert.equal((await detail(id)).events[0].confidence,'preview');
  const work=await (await request('/api/gmail/sync')).json();
  const record=work.records.find(r=>r.id===id);
  assert.deepEqual(record.markers.sort(),[pixelPath(late),new URL(late.unsubscribeUrl).pathname,new URL(link.trackedUrl).pathname].sort());
  assert.equal(work.domain,'frc11096.org');
  const sentAt=Date.now()-600000;
  assert.equal((await gmail(id,{sent:{at:sentAt,thread_id:'18c0ffee12345678'}})).status,200);
  let result=await detail(id);
  assert.equal(result.message.status,'active'); assert.equal(result.message.sent_at,sentAt); assert.equal(result.message.gmail_thread_id,'18c0ffee12345678');
  assert.equal(result.message.opens,1);
  assert.equal(result.events.find(e=>e.kind==='sent').confidence,'gmail');
  // Sent a minute ago: the same early request falls in the sending window.
  const quick=await create({recipient:'quick@example.com'});
  await request(pixelPath(quick)); await flush();
  await gmail(quick.message.id,{sent:{at:Date.now()-60000,thread_id:'18c0ffee87654321'}});
  result=await detail(quick.message.id);
  assert.equal(result.message.opens,0); assert.match(result.events.find(e=>e.kind==='open').detail,/Within 3 minutes/);
  // An automatic reply does not close the conversation, a real one does, repeats are ignored.
  await gmail(id,{events:[{kind:'auto_reply',at:Date.now()-300000,ref:'18c0ffee00000001'}]});
  assert.equal((await detail(id)).message.status,'active');
  const reply={events:[{kind:'replied',at:Date.now()-60000,ref:'18c0ffee00000002'}]};
  assert.equal((await (await gmail(id,reply)).json()).status,'replied');
  await gmail(id,reply);
  result=await detail(id);
  assert.equal(result.events.filter(e=>e.kind==='replied').length,1);
  assert.equal(result.events.filter(e=>e.kind==='auto_reply').length,1);
  assert.ok(!(await (await request('/api/gmail/sync')).json()).records.some(r=>r.id===id),'replied emails are no longer checked');
  // A bounce for a named address puts that address on the do-not-contact list.
  const bounced=await create({recipient:'bounce@example.com'});
  await gmail(bounced.message.id,{sent:{at:Date.now()-60000,thread_id:'18c0ffee11111111'},events:[{kind:'bounce',at:Date.now(),ref:'18c0ffee00000003',address:'Bounce@Example.com'}]});
  assert.ok(await db.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind('bounce@example.com').first());
  assert.equal((await detail(bounced.message.id)).message.delivery_status,'bounce');
  // Validation and ownership.
  assert.equal((await gmail(id,{events:[{kind:'opened',at:Date.now(),ref:'x'}]})).status,400);
  assert.equal((await gmail(id,{sent:{at:Date.now()+86400000,thread_id:'18c0ffee12345678'}})).status,400);
  assert.equal((await gmail(id,{sent:{at:Date.now(),thread_id:'not a thread'}})).status,400);
  await db.prepare('UPDATE messages SET owner=? WHERE id=?').bind('other@frc11096.org',quick.message.id).run();
  assert.equal((await gmail(quick.message.id,{events:[{kind:'replied',at:Date.now(),ref:'18c0ffee00000004'}]})).status,403);
  assert.ok(!(await (await request('/api/gmail/sync')).json()).records.some(r=>r.id===quick.message.id),'only my own records');
});
test('tracked links preserve visible text, escape HTML, and use stored destinations',async()=>{
  const message=await create(); const id=message.message.id;
  const body={label:'Sponsor <packet> & "tiers"',destination:'https://example.com/packet?year=2027#tiers'};
  const first=await (await request(`/api/messages/${id}/links`,'POST',body)).json();
  const second=await (await request(`/api/messages/${id}/links`,'POST',body)).json();
  assert.equal(first.id,second.id);
  assert.match(first.html,/&lt;packet&gt; &amp; &quot;tiers&quot;/);
  const path=new URL(first.trackedUrl).pathname;
  const response=await request(path+'?url=https://evil.example/');
  assert.equal(response.status,302);
  assert.equal(response.headers.get('location'),body.destination);
  assert.equal(response.headers.get('referrer-policy'),'no-referrer');
  await markSent(id);
  await request(path,'GET',undefined,{'user-agent':'Mozilla/5.0'});
  await request(path,'GET',undefined,{'user-agent':'Mozilla/5.0','sec-purpose':'prefetch'});
  await flush();
  const result=await detail(id);
  assert.equal(result.message.clicks,1);
  assert.equal(result.message.automated,1);
});
test('dangerous and nested redirect destinations are rejected',async()=>{
  const message=await create();
  for(const destination of ['javascript:alert(1)','http://example.com','https://user:pass@example.com','https://127.0.0.1/','https://[::1]/','https://localhost/','https://printer.local/','https://example.com:444/','https://example.internal/']) {
    assert.equal((await request(`/api/messages/${message.message.id}/links`,'POST',{label:'Test',destination})).status,400,destination);
  }
});
test('tracked links require an exact approved host and reject deceptive URL labels',async()=>{
  const message=await create(); const path=`/api/messages/${message.message.id}/links`;
  for (const destination of ['https://unapproved.example/','https://example.com.evil.example/','https://sub.example.com/','https://outreach.frc11096.org/l/00000000-0000-4000-8000-000000000000']) {
    assert.equal((await request(path,'POST',{label:'Packet',destination})).status,400);
  }
  assert.equal((await request(path,'POST',{label:'https://trusted.example/',destination:'https://example.com/packet'})).status,400);
  assert.equal((await request(path,'POST',{label:'https://example.com/packet',destination:'https://example.com/packet'})).status,201);
});
test('opt-out GET is inert; POST persists suppression and stops tracking',async()=>{
  const message=await create({recipient:'optout@example.com'}); const id=message.message.id;
  await markSent(id);
  const path=new URL(message.unsubscribeUrl).pathname;
  const preferencePage = await request(path);
  assert.equal(preferencePage.status,200);
  assert.equal(preferencePage.headers.get('referrer-policy'),'same-origin');
  assert.equal(await db.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind('optout@example.com').first(),null);
  assert.equal((await request(path,'POST',{}, {Origin:'https://evil.example'})).status,403);
  assert.equal((await request(path,'POST',{}, {Origin:'null'})).status,403);
  assert.equal((await request(path,'POST',{})).status,200);
  await request(pixelPath(message)); await flush();
  assert.equal((await detail(id)).message.opens,0);
  assert.equal((await request('/api/messages','POST',{id:crypto.randomUUID(),recipient:'optout@example.com',subject:'Blocked'})).status,409);
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{tracking_enabled:true})).status,409);
});
test('only a sender can modify their records',async()=>{
  const message=await create();
  await db.prepare('UPDATE messages SET owner=? WHERE id=?').bind('other@frc11096.org',message.message.id).run();
  assert.equal((await markSent(message.message.id)).status,403);
  assert.equal((await request(`/api/messages/${message.message.id}/links`,'POST',{label:'Test',destination:'https://example.com'})).status,403);
});
test('archiving disables signals and leaves links usable',async()=>{
  const message=await create(); const id=message.message.id;
  const link=await (await request(`/api/messages/${id}/links`,'POST',{label:'Packet',destination:'https://example.com/packet'})).json();
  await request(`/api/messages/${id}`,'PATCH',{status:'archived'});
  await request(pixelPath(message));
  const response=await request(new URL(link.trackedUrl).pathname);
  assert.equal(response.status,302);
  assert.equal((await detail(id)).message.opens,0);
  assert.equal((await markSent(id)).status,409);
});
test('one patch cannot archive and re-enable tracking',async()=>{
  const message=await create(); const id=message.message.id;
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{status:'archived',tracking_enabled:true})).status,409);
  assert.equal((await detail(id)).message.status,'prepared');
});
test('sent and disabled records cannot reissue insertion markup or add links',async()=>{
  for (const changes of [{status:'active'},{tracking_enabled:false}]) {
    const input={id:crypto.randomUUID(),recipient:'stale-compose@example.com',company:'Test',subject:'Stale compose'};
    await create(input);
    await request(`/api/messages/${input.id}`,'PATCH',changes);
    assert.equal((await request('/api/messages','POST',input)).status,409);
    assert.equal((await request(`/api/messages/${input.id}/links`,'POST',{label:'Packet',destination:'https://example.com/packet'})).status,409);
  }
});
test('SMTP2GO webhook authenticates, deduplicates, imports exact IDs, and suppresses hard bounces',async()=>{
  const body={event:'delivered',time:new Date().toISOString(),email_id:'test-provider-123',from_address:'brycel@frc11096.org',rcpt:'provider@example.com',subject:'Provider test',id:'delivery-123'};
  assert.equal((await request('/webhooks/smtp2go','POST',body)).status,401);
  const headers={Authorization:`Bearer ${webhookSecret}`};
  assert.equal((await request('/webhooks/smtp2go','POST',body,headers)).status,200);
  assert.equal((await request('/webhooks/smtp2go','POST',body,headers)).status,200);
  const row=await db.prepare('SELECT * FROM messages WHERE provider_id=?').bind(body.email_id).first();
  assert.equal((await detail(row.id)).events.length,1);
  assert.equal((await detail(row.id)).message.delivery_status,'delivered');
  assert.equal((await request('/webhooks/smtp2go','POST',{...body,event:'bounce',bounce:'hard',id:'bounce-123'},headers)).status,200);
  assert.ok(await db.prepare('SELECT 1 FROM suppressions WHERE recipient=?').bind(body.rcpt).first());
  assert.equal((await request('/webhooks/smtp2go','POST',{...body,from_address:'attacker@evil.example'},headers)).status,403);
});
test('message retention can remove metadata without breaking old redirects',async()=>{
  const message=await create();const id=message.message.id;
  const link=await (await request(`/api/messages/${id}/links`,'POST',{label:'Packet',destination:'https://example.com/old'})).json();
  await db.prepare('DELETE FROM messages WHERE id=?').bind(id).run();
  assert.equal((await request(new URL(link.trackedUrl).pathname)).headers.get('location'),'https://example.com/old');
  assert.equal(await db.prepare('SELECT message_id FROM links WHERE id=?').bind(link.id).first('message_id'),null);
});

test('administrators manage team members', async () => {
  assert.equal((await request('/api/team','POST',{email:'x@gmail.com'})).status,400);
  assert.equal((await request('/api/team','POST',{email:'Alex@frc11096.org'})).status,200);
  const list = await (await request('/api/team')).json();
  assert.deepEqual(list.members.map(m => m.email),['alex@frc11096.org']);
  assert.equal((await request('/api/team/alex%40frc11096.org','DELETE')).status,200);
  assert.deepEqual((await (await request('/api/team')).json()).members,[]);
});

// A signed-in dashboard session for any address, on the production-style host.
async function as(address, path, method='GET', body) {
  const jwt=await new SignJWT({email:address}).setProtectedHeader({alg:'RS256',kid:'test-key'})
    .setIssuer('https://test-team.cloudflareaccess.com').setAudience('test-access-app').setIssuedAt().setExpirationTime('1h').sign(privateKey);
  return mf.dispatchFetch('https://outreach.frc11096.org'+path,{method,redirect:'manual',
    headers:{'Content-Type':'application/json',Origin:origin,'X-Outreach-Action':'1',cookie:`CF_Authorization=${jwt}`},body:body===undefined?undefined:JSON.stringify(body)});
}
test('roles: members cannot administer, administrators can, owners and self are protected', async () => {
  assert.equal((await as('sam@frc11096.org','/api/me')).status,401);
  const added = await (await request('/api/team','POST',{emails:['sam@frc11096.org','Riley@frc11096.org','brycel@frc11096.org']})).json();
  assert.equal(added.added,2);
  assert.equal((await request('/api/team','POST',{emails:['ok@frc11096.org','x@gmail.com']})).status,400);
  assert.equal(await db.prepare("SELECT 1 FROM team_members WHERE email='ok@frc11096.org'").first(),null);
  const me = await (await as('sam@frc11096.org','/api/me')).json();
  assert.equal(me.admin,false); assert.equal(me.owner,false);
  for (const [path, method, body] of [['/api/team','GET'],['/api/team','POST',{email:'pal@frc11096.org'}],['/api/team/riley%40frc11096.org','PATCH',{role:'admin'}],
    ['/api/admin/settings','GET'],['/api/admin/settings','PUT',{retentionDays:30}],['/api/admin/overview','GET'],['/api/admin/tokens','GET']]) {
    assert.equal((await as('sam@frc11096.org',path,method,body)).status,403,path);
  }
  assert.equal((await request('/api/team/sam%40frc11096.org','PATCH',{role:'boss'})).status,400);
  assert.equal((await request('/api/team/nobody%40frc11096.org','PATCH',{role:'admin'})).status,404);
  assert.equal((await request('/api/team/sam%40frc11096.org','PATCH',{role:'admin'})).status,200);
  assert.equal((await (await as('sam@frc11096.org','/api/me')).json()).admin,true);
  // An administrator manages others, but not the owner or their own access.
  assert.equal((await as('sam@frc11096.org','/api/team/brycel%40frc11096.org','DELETE')).status,409);
  assert.equal((await as('sam@frc11096.org','/api/team/sam%40frc11096.org','PATCH',{role:'member'})).status,409);
  assert.equal((await as('sam@frc11096.org','/api/team/sam%40frc11096.org','DELETE')).status,409);
  assert.equal((await as('sam@frc11096.org','/api/team/riley%40frc11096.org','DELETE')).status,200);
  const team = await (await as('sam@frc11096.org','/api/team')).json();
  assert.deepEqual(team.owners.map(o => o.email),['brycel@frc11096.org']);
  assert.deepEqual(team.members.map(m => [m.email,m.role]),[['sam@frc11096.org','admin']]);
  assert.ok(team.former.some(f => f.email==='other@frc11096.org' && f.conversations>=1));
  const log = (await (await request('/api/admin/overview')).json()).audit.map(entry => entry.action);
  for (const action of ['team.add','team.role','team.remove']) assert.ok(log.includes(action),action);
  await request('/api/team/sam%40frc11096.org','DELETE');
  assert.equal((await as('sam@frc11096.org','/api/me')).status,401);
});
test('administrators can archive or stop tracking a teammate’s conversation, and nothing else', async () => {
  const message=await create({recipient:'left@example.com'}); const id=message.message.id;
  await db.prepare('UPDATE messages SET owner=? WHERE id=?').bind('other@frc11096.org',id).run();
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{status:'replied'})).status,403);
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{status:'archived',follow_up_at:1})).status,403);
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{tracking_enabled:false})).status,200);
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{status:'archived'})).status,200);
  const result=await detail(id);
  assert.equal(result.message.status,'archived');
  assert.match(result.events[0].detail,/administrator preview@frc11096\.org/);
  await request('/api/team','POST',{email:'member@frc11096.org'});
  const other=await create({recipient:'kept@example.com'});
  assert.equal((await as('member@frc11096.org',`/api/messages/${other.message.id}`,'PATCH',{status:'archived'})).status,403);
  await request('/api/team/member%40frc11096.org','DELETE');
});
test('settings: link destinations and retention are managed from the dashboard', async () => {
  const initial = await (await request('/api/admin/settings')).json();
  assert.equal(initial.linkHostsSource,'default'); assert.equal(initial.retentionDays,180);
  for (const bad of [{linkHosts:''},{linkHosts:'not a host!'},{linkHosts:'localhost'},{retentionDays:5},{retentionDays:'90'},{}]) {
    assert.equal((await request('/api/admin/settings','PUT',bad)).status,400,JSON.stringify(bad));
  }
  assert.equal((await request('/api/admin/settings','PUT',{linkHosts:'https://Partner.example/page\nexample.com',retentionDays:90})).status,200);
  const saved = await (await request('/api/admin/settings')).json();
  assert.equal(saved.linkHosts,'partner.example,example.com'); assert.equal(saved.linkHostsSource,'dashboard'); assert.equal(saved.retentionDays,90);
  assert.equal((await (await request('/api/me')).json()).retentionDays,90);
  const message=await create({recipient:'settings@example.com'}); const id=message.message.id;
  assert.equal((await request(`/api/messages/${id}/links`,'POST',{label:'Partner',destination:'https://partner.example/a'})).status,201);
  assert.equal((await request(`/api/messages/${id}/links`,'POST',{label:'Team site',destination:'https://sponsor.frc11096.org/'})).status,400);
  assert.equal((await request('/api/admin/settings','PUT',{linkHosts:'*'})).status,200);
  assert.equal((await request(`/api/messages/${id}/links`,'POST',{label:'Anywhere',destination:'https://anywhere.example/'})).status,201);
  // Cleanup honours the configured window and records that it ran.
  const old=await create({recipient:'old@example.com'});
  await db.prepare('UPDATE messages SET created_at=? WHERE id=?').bind(Date.now()-100*86400000,old.message.id).run();
  const worker=await mf.getWorker(); await worker.scheduled({cron:'17 10 * * *'});
  assert.equal((await request(`/api/messages/${old.message.id}`)).status,404);
  assert.equal((await request(`/api/messages/${id}`)).status,200);
  const overview=await (await request('/api/admin/overview')).json();
  assert.ok(overview.lastCleanupAt>Date.now()-60000); assert.ok(overview.counts.conversations>=1);
  assert.equal(overview.config.webhook,true); assert.equal('SMTP2GO_WEBHOOK_SECRET' in overview.config,false);
  assert.ok(!JSON.stringify(overview).includes(webhookSecret));
});
test('administrators see and revoke any member’s assistant tokens', async () => {
  const made = await (await request('/api/tokens','POST',{name:'Shared laptop'})).json();
  const all = await (await request('/api/admin/tokens')).json();
  assert.ok(all.tokens.some(t => t.id===made.id && t.owner==='preview@frc11096.org' && !('token_hash' in t)));
  assert.equal((await request(`/api/admin/tokens/${made.id}`,'DELETE')).status,200);
  assert.equal(await db.prepare('SELECT 1 FROM api_tokens WHERE id=?').bind(made.id).first(),null);
});
test('someone without access opening the dashboard gets a readable page', async () => {
  const page = await mf.dispatchFetch('https://outreach.frc11096.org/team/',{headers:{accept:'text/html'}});
  assert.equal(page.status,401);
  assert.match(await page.text(),/ask a team administrator/);
});
