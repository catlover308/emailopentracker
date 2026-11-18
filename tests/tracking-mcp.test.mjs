import {test, before, after} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {Miniflare, convertV4MiniflareOptions} from 'miniflare';

let mf, db;
const origin = 'http://localhost:8787';
const team = 'https://outreach.frc11096.org';
const sponsor = 'https://sponsor.frc11096.org';
before(async () => {
  mf = new Miniflare(convertV4MiniflareOptions({modules:true,scriptPath:'dist/worker.js',compatibilityDate:'2026-10-26',compatibilityFlags:['nodejs_compat'],
    outboundService: async () => { throw new Error('Tests must not make live outbound requests'); },
    d1Databases:['DB'],bindings:{APP_ENV:'development',PUBLIC_ORIGIN:origin,TRACKING_ORIGIN:sponsor,ALLOWED_DOMAIN:'frc11096.org',
      ALLOWED_SENDERS:'brycel@frc11096.org',TRACKED_LINK_HOSTS:'*'}}));
  db = await mf.getD1Database('DB');
  for (const file of ['0001_initial','0002_team_members','0003_api_tokens','0004_roles_settings','0005_gmail_sync']) {
    const sql = await readFile(`migrations/${file}.sql`,'utf8');
    for (const statement of sql.split(';').filter(s => s.trim())) await db.prepare(statement).run();
  }
});
after(async () => { if (mf) await mf.dispose(); });
const browser = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)';
const request = (path, method='GET', body, extra={}) => mf.dispatchFetch(origin+path,{method,redirect:'manual',cf:{asn:7922},
  headers:{'Content-Type':'application/json',Origin:origin,'X-Outreach-Action':'1','user-agent':browser,...extra},body:body===undefined?undefined:JSON.stringify(body)});
// Moves the send time ten minutes back, past the 3-minute sending window.
const backdate = id => db.prepare('UPDATE messages SET sent_at=sent_at-600000 WHERE id=?').bind(id).run();
const flush = () => db.prepare('SELECT COUNT(*) AS count FROM events').first();
let rpcId = 0;
async function rpc(token, method, params) {
  const response = await mf.dispatchFetch(team+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',...(token?{Authorization:`Bearer ${token}`}:{})},
    body:JSON.stringify({jsonrpc:'2.0',id:++rpcId,method,params})});
  return {status:response.status, body:response.status===200 ? await response.json() : null};
}
async function tool(token, name, args={}) {
  const {body} = await rpc(token,'tools/call',{name,arguments:args});
  const text = body.result.content[0].text;
  return body.result.isError ? {error:text} : JSON.parse(text);
}

test('new tracking URLs use the sponsor hostname and both hostnames serve them',async()=>{
  const id = crypto.randomUUID();
  const created = await (await request('/api/messages','POST',{id,recipient:'host@example.com',company:'Host test',subject:'Test'})).json();
  assert.ok(created.pixelHtml.includes(`${sponsor}/i/`));
  assert.ok(created.unsubscribeUrl.startsWith(`${sponsor}/u/`));
  const link = await (await request(`/api/messages/${id}/links`,'POST',{label:'Sponsor packet',destination:`${sponsor}/`})).json();
  assert.ok(link.trackedUrl.startsWith(`${sponsor}/l/`));
  await request(`/api/messages/${id}`,'PATCH',{status:'active'});
  await backdate(id);
  const path = new URL(link.trackedUrl).pathname;
  for (const host of [sponsor, team]) {
    const redirect = await mf.dispatchFetch(host+path,{redirect:'manual',cf:{asn:7922},headers:{'user-agent':browser}});
    assert.equal(redirect.status,302);
    assert.equal(redirect.headers.get('location'),`${sponsor}/`);
    // HEAD checks serving without recording: a pixel and link fetched together is a scanner burst.
    const pixel = await mf.dispatchFetch(host+new URL(created.pixelHtml.match(/src="([^"]+)/)[1]).pathname,{method:'HEAD'});
    assert.equal(pixel.headers.get('content-type'),'image/gif');
    assert.equal((await mf.dispatchFetch(host+new URL(created.unsubscribeUrl).pathname)).status,200);
  }
  await flush();
  const detail = await (await request(`/api/messages/${id}`)).json();
  assert.equal(detail.links[0].clicks,1);
  assert.equal(detail.message.clicks,1);
});
test('the sponsor hostname serves nothing but tracking paths',async()=>{
  for (const path of ['/','/team/','/api/me','/mcp','/brand.svg']) assert.equal((await mf.dispatchFetch(sponsor+path,{redirect:'manual'})).status,404,path);
});
test('sponsor site pages are valid destinations but tracking URLs on either host are not',async()=>{
  const id = crypto.randomUUID();
  await request('/api/messages','POST',{id,recipient:'nested@example.com',subject:'Test'});
  assert.equal((await request(`/api/messages/${id}/links`,'POST',{label:'Tiers',destination:`${sponsor}/tiers`})).status,201);
  assert.equal((await request(`/api/messages/${id}/links`,'POST',{label:'Loop',destination:`${sponsor}/l/${crypto.randomUUID()}`})).status,400);
});
test('activity lists counted signals with their conversation and link',async()=>{
  const activity = await (await request('/api/activity')).json();
  const click = activity.events.find(event => event.kind==='click');
  assert.equal(click.company,'Host test');
  assert.equal(click.link_label,'Sponsor packet');
  assert.ok(!activity.events.some(event => ['preview','automated'].includes(event.confidence)));
});
test('access tokens are shown once, stored hashed, scoped to their owner and revocable',async()=>{
  assert.equal((await rpc(null,'ping')).status,401);
  assert.equal((await rpc('otr_'+'0'.repeat(48),'ping')).status,401);
  const made = await (await request('/api/tokens','POST',{name:'Laptop'})).json();
  assert.match(made.token,/^otr_[0-9a-f]{48}$/);
  const stored = await db.prepare('SELECT token_hash FROM api_tokens').first();
  assert.ok(!stored.token_hash.includes(made.token.slice(4)));
  const listing = await (await request('/api/tokens')).json();
  assert.equal(listing.tokens.length,1); assert.equal('token' in listing.tokens[0],false);
  // The local preview identity is not an approved account in production.
  assert.equal((await rpc(made.token,'ping')).status,401);
  await db.prepare("INSERT INTO team_members (email,added_by,created_at) VALUES ('preview@frc11096.org','brycel@frc11096.org',0)").run();
  assert.equal((await rpc(made.token,'ping')).status,200);
  assert.equal((await mf.dispatchFetch(team+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${made.token}`,Origin:'https://evil.example'},body:'{}'})).status,403);
  assert.equal((await mf.dispatchFetch(team+'/mcp',{headers:{Authorization:`Bearer ${made.token}`}})).status,405);
  // Tokens cannot mint tokens or reach the dashboard API.
  assert.equal((await mf.dispatchFetch(team+'/api/tokens',{headers:{Authorization:`Bearer ${made.token}`}})).status,401);
  assert.equal((await request(`/api/tokens/${made.id}`,'DELETE')).status,200);
  assert.equal((await rpc(made.token,'ping')).status,401);
});
test('MCP initializes, lists tools, and runs the prepare → link → sent → follow-up flow',async()=>{
  const {token} = await (await request('/api/tokens','POST',{name:'Flow'})).json();
  const init = await rpc(token,'initialize',{protocolVersion:'2025-03-26',capabilities:{},clientInfo:{name:'test',version:'0'}});
  assert.equal(init.body.result.protocolVersion,'2025-03-26');
  assert.ok(init.body.result.capabilities.tools);
  const note = await mf.dispatchFetch(team+'/mcp',{method:'POST',headers:{'Content-Type':'application/json',Authorization:`Bearer ${token}`},body:JSON.stringify({jsonrpc:'2.0',method:'notifications/initialized'})});
  assert.equal(note.status,202);
  const tools = (await rpc(token,'tools/list')).body.result.tools;
  assert.ok(tools.length>=9 && tools.every(t => t.name && t.description && t.inputSchema.type==='object'));
  assert.equal((await rpc(token,'nope')).body.error.code,-32601);

  const prepared = await tool(token,'prepare_tracked_email',{recipient:'mcp@example.com',company:'Harbor Machine Works'});
  assert.equal(prepared.conversation.status,'prepared');
  assert.ok(prepared.open_pixel_html.includes(`${sponsor}/i/`));
  const id = prepared.conversation.id;
  const link = await tool(token,'add_tracked_link',{conversation_id:id,link_text:'Sponsorship tiers',url:`${sponsor}/tiers`});
  assert.ok(link.tracked_url.startsWith(`${sponsor}/l/`));
  assert.match((await tool(token,'add_tracked_link',{conversation_id:id,link_text:'Bad',url:'http://insecure.example/'})).error,/HTTPS/);
  const sent = await tool(token,'update_conversation',{id,status:'sent',follow_up_at:'2027-01-05T17:00:00Z'});
  assert.equal(sent.conversation.status,'sent');
  assert.equal(sent.conversation.follow_up_at,'2027-01-05T17:00:00.000Z');
  await backdate(id);
  await mf.dispatchFetch(link.tracked_url,{redirect:'manual',cf:{asn:7922},headers:{'user-agent':browser}}); await flush();
  const detail = await tool(token,'get_conversation',{id});
  assert.equal(detail.links[0].link_signals,1); assert.equal(detail.editable_by_me,true);
  assert.ok(detail.timeline.some(event => event.kind==='click' && event.link==='Sponsorship tiers'));
  const listed = await tool(token,'list_conversations',{query:'harbor',status:'sent'});
  assert.equal(listed.total,1);
  assert.equal((await tool(token,'list_follow_ups')).upcoming[0].id,id);
  assert.ok((await tool(token,'recent_activity',{days:1})).events.some(event => event.conversation_id===id));

  // Someone else's conversation is readable but not editable.
  const other = crypto.randomUUID();
  await db.prepare("INSERT INTO messages (id,owner,recipient,subject,source,created_at,pixel_token,unsubscribe_token) VALUES (?,?,?,?,'gmail',0,?,?)")
    .bind(other,'brycel@frc11096.org','theirs@example.com','Theirs',crypto.randomUUID(),crypto.randomUUID()).run();
  assert.match((await tool(token,'update_conversation',{id:other,status:'archived'})).error,/Only the sender/);
  await tool(token,'add_do_not_contact',{email:'Stop@Example.com',reason:'Asked us to stop'});
  assert.equal((await tool(token,'list_do_not_contact')).addresses[0].email,'stop@example.com');
  assert.match((await tool(token,'prepare_tracked_email',{recipient:'stop@example.com'})).error,/do-not-contact/);
  // An administrator can take an address back off the list.
  assert.equal((await request('/api/suppressions/'+encodeURIComponent('stop@example.com'),'DELETE')).status,200);
  assert.equal((await tool(token,'list_do_not_contact')).addresses.length,0);
});
