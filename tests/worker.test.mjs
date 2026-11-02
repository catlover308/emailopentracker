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
  for (const file of ['0001_initial','0002_team_members']) {
    const sql = await readFile(`migrations/${file}.sql`,'utf8');
    for (const statement of sql.split(';').filter(s => s.trim())) await db.prepare(statement).run();
  }
});
after(async () => { if (mf) await mf.dispose(); });
async function request(path, method='GET', body, extra={}) {
  return mf.dispatchFetch(origin+path,{method,redirect:'manual',headers:{'Content-Type':'application/json',Origin:origin,'X-Outreach-Action':'1',...extra},body:body===undefined?undefined:JSON.stringify(body)});
}
async function create(overrides={}) {
  const body={id:crypto.randomUUID(),recipient:'contact@example.com',company:'Fictional test sponsor',subject:'Test only',...overrides};
  const response=await request('/api/messages','POST',body);
  assert.equal(response.status,201,await response.clone().text());
  return response.json();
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
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{status:'active'})).status,200);
  await request(path,'GET',undefined,{'user-agent':'GoogleImageProxy'});
  await request(path,'GET',undefined,{'user-agent':'GoogleImageProxy'});
  await request(path,'GET',undefined,{'user-agent':'Proofpoint scanner'});
  await flush();
  const result=await detail(id);
  assert.equal(result.message.opens,1);
  assert.equal(result.message.automated,1);
  assert.equal(result.events.filter(e=>e.kind==='marked_sent').length,1);
  assert.ok(result.events.every(e=>!('ip' in e)&&!('user_agent' in e)));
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
  await request(`/api/messages/${id}`,'PATCH',{status:'active'});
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
  await request(`/api/messages/${id}`,'PATCH',{status:'active'});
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
  assert.equal((await request(`/api/messages/${message.message.id}`,'PATCH',{status:'active'})).status,403);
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
  assert.equal((await request(`/api/messages/${id}`,'PATCH',{status:'active'})).status,409);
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
