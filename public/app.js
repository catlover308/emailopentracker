const $ = selector => document.querySelector(selector);
const state = {messages: [], activity: [], filter: 'all', query: '', mine: false, user: null, view: 'overview', detail: null, refreshedAt: 0};
const DAY = 86400000;
const VIEWS = {overview: 'Conversations', followups: 'Follow-ups due', suppressions: 'Do not contact', team: 'Team access', settings: 'Settings', assistants: 'Assistants', setup: 'How tracking works'};
const STATUS = {prepared: 'Not sent yet', active: 'Sent', replied: 'Replied', archived: 'Archived'};

const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const plural = (count, noun, many = `${noun}s`) => `${count} ${count === 1 ? noun : many}`;
const clock = value => new Date(value).toLocaleTimeString(undefined, {hour: 'numeric', minute: '2-digit'});
const dayName = value => new Date(value).toLocaleDateString(undefined, {month: 'short', day: 'numeric'});
const dateTime = value => `${dayName(value)}, ${clock(value)}`;
function ago(value) {
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  if (minutes < 2880) return 'Yesterday';
  if (minutes < 7 * 1440) return `${Math.floor(minutes / 1440)} days ago`;
  return dayName(value);
}
function until(value) {
  const days = Math.round((startOfDay(value) - startOfDay(Date.now())) / DAY);
  if (days === 0) return 'today';
  if (days === -1) return 'yesterday';
  if (days === 1) return 'tomorrow';
  return days < 0 ? `${-days} days ago` : `in ${days} days`;
}
const startOfDay = value => new Date(value).setHours(0, 0, 0, 0);
const name = message => message.company || message.recipient;
const mineOnly = message => message.owner === state.user?.email;
const live = message => message.status === 'active' && !message.suppressed;
const due = message => live(message) && message.follow_up_at && message.follow_up_at <= Date.now();
const waiting = message => message.status === 'prepared' && !message.suppressed && message.tracking_enabled;
const signalText = message => `${plural(message.opens, 'open signal')}, ${plural(message.clicks, 'link signal')}`;
let toastTimer;

async function api(path, options = {}) {
  const response = await fetch(path, {...options, headers: {'Content-Type': 'application/json', 'X-Outreach-Action': '1', ...options.headers}});
  let result;
  try { result = await response.json(); }
  // A sign-in page instead of JSON means the dashboard session ran out.
  catch { throw new Error('Your session has ended. Reload the page to sign in again.'); }
  if (!response.ok) throw new Error(result.error || 'The request could not be completed.');
  return result;
}
// The browser's own confirm() box, opened over a modal <dialog>, can freeze or
// crash some browsers (Firefox-based ones especially). Every confirmation uses
// this in-page dialog instead. Resolves true only for the confirm button.
function ask(text, ok = 'Confirm') {
  return new Promise(resolve => {
    const dialog = $('#confirm-dialog');
    $('#confirm-text').textContent = text;
    $('#confirm-ok').textContent = ok;
    dialog.returnValue = '';
    dialog.addEventListener('close', () => resolve(dialog.returnValue === 'ok'), {once: true});
    dialog.showModal();
    $('#confirm-cancel').focus();
  });
}
// Which code is running: the git commit stamped in by npm run deploy, and
// Cloudflare's version ID and upload time.
function buildText(build) {
  if (!build || (!build.commit && !build.version)) return 'Version details are not available for this deployment.';
  const parts = [];
  if (build.commit) parts.push(`Commit ${build.commit}`);
  if (build.deployedAt) parts.push(`deployed ${dateTime(new Date(build.deployedAt).getTime())}`);
  if (build.version) parts.push(`version ${build.version.slice(0, 8)}`);
  return parts.join(' · ');
}
function showError(error) { $('#error').textContent = error.message; $('#error').hidden = false; }
function toast(text) { clearTimeout(toastTimer); $('#toast').textContent = text; $('#toast').hidden = false; toastTimer = setTimeout(() => $('#toast').hidden = true, 5000); }

async function refresh() {
  $('#refresh').disabled = true;
  try {
    const [messages, activity] = await Promise.all([api('/api/messages'), api('/api/activity')]);
    state.messages = messages.messages;
    state.activity = activity.events;
    state.refreshedAt = Date.now();
    render();
    if (state.view === 'suppressions') await loadSuppressions();
    $('#last-refreshed').textContent = `Updated ${clock(state.refreshedAt)}`;
    $('#error').hidden = true;
  } catch (error) { showError(error); }
  finally { $('#refresh').disabled = false; }
}

/* ---------- Overview ---------- */

// The queue of things only this person can do, most pressing first.
function needs() {
  const mine = state.messages.filter(mineOnly);
  const lastClick = new Map();
  for (const event of state.activity) if (event.kind === 'click' && !lastClick.has(event.message_id)) lastClick.set(event.message_id, event);
  return [
    ...mine.filter(due).sort((a, b) => a.follow_up_at - b.follow_up_at).map(m => ({m, kind: 'due',
      line: `Follow-up was due ${until(m.follow_up_at)} · ${signalText(m)} since sending`})),
    ...mine.filter(waiting).filter(m => Date.now() - m.created_at > 30 * 60000 || m.previews).map(m => ({m, kind: 'unsent',
      line: `Tracking added ${ago(m.created_at).toLowerCase()}, not found in Sent yet${m.previews ? ` · ${plural(m.previews, 'request')} arrived and ${m.previews === 1 ? 'was' : 'were'} not counted` : ''}`})),
    ...mine.filter(m => live(m) && !m.follow_up_at && lastClick.has(m.id) && Date.now() - lastClick.get(m.id).occurred_at < 3 * DAY).map(m => ({m, kind: 'warm',
      line: `Link signal ${ago(lastClick.get(m.id).occurred_at).toLowerCase()} and no follow-up planned`}))
  ];
}

function needRow({m, kind, line}) {
  const action = kind === 'unsent'
    ? `<button class="button small" data-quick="active" data-id="${m.id}">Mark sent</button>`
    : kind === 'due'
      ? `<button class="text-button" data-quick="replied" data-id="${m.id}">Got a reply</button><button class="button small" data-detail="${m.id}">Review</button>`
      : `<button class="button small" data-detail="${m.id}">Plan follow-up</button>`;
  return `<li><div class="main"><button class="open-row" data-detail="${m.id}">${escape(name(m))}</button><small>${escape(line)}</small></div><div class="actions">${action}</div></li>`;
}

function trail(message, events) {
  if (!message.sent_at) return '<span class="dash" title="Not sent yet">–</span>';
  const width = 150, days = 14, end = Date.now(), start = end - days * DAY;
  const x = time => (4 + (Math.max(start, time) - start) / (end - start) * (width - 8)).toFixed(1);
  const marks = events.filter(e => e.occurred_at >= start && ['open', 'click', 'replied'].includes(e.kind))
    .sort((a, b) => (a.kind === 'click') - (b.kind === 'click') || a.occurred_at - b.occurred_at)
    .map(e => e.kind === 'replied'
      ? `<path class="reply" d="M${x(e.occurred_at)} 5l4 5-4 5-4-5z"/>`
      : `<circle class="${e.kind}" cx="${x(e.occurred_at)}" cy="10" r="${e.kind === 'click' ? 4 : 3.25}"/>`).join('');
  const sent = message.sent_at >= start ? `<path class="sent" d="M${x(message.sent_at)} 4v12"/>` : '';
  const label = `Last 14 days: ${plural(events.filter(e => e.kind === 'open' && e.occurred_at >= start).length, 'open signal')}, ${plural(events.filter(e => e.kind === 'click' && e.occurred_at >= start).length, 'link signal')}`;
  return `<svg class="trail" viewBox="0 0 ${width} 20" role="img" aria-label="${label}"><title>${label}</title><path class="base" d="M0 10.5h${width}"/>${sent}${marks}</svg>`;
}

function render() {
  const messages = state.messages;
  const queue = needs();
  const dueCount = messages.filter(m => mineOnly(m) && due(m)).length;
  $('#due-badge').textContent = dueCount;
  $('#due-badge').hidden = !dueCount;

  // The finding: what needs attention, or how things stand when nothing does.
  const unsent = queue.filter(item => item.kind === 'unsent').length;
  const parts = [];
  if (dueCount) parts.push(`${plural(dueCount, 'follow-up is', 'follow-ups are')} due`);
  if (unsent) parts.push(`${plural(unsent, 'email has', 'emails have')} tracking but ${unsent === 1 ? 'has' : 'have'} not shown up in Sent`);
  const open = messages.filter(live).length;
  $('#finding').textContent = parts.length ? `${parts.join(' and ')}.`.replace(/^./, c => c.toUpperCase())
    : messages.length ? `Nothing needs you right now. ${plural(open, 'sent email is', 'sent emails are')} waiting on a reply.`
    : 'No tracked email yet. Write one in Gmail and choose Track sponsor email.';

  $('#needs').innerHTML = queue.length ? queue.slice(0, 5).map(needRow).join('')
    : `<li class="quiet">${messages.length ? 'Nothing waiting to be sent and no follow-ups due.' : 'Emails you track will show up here when they need a next step.'}</li>`;
  $('#needs-all').hidden = queue.length <= 5;

  const shown = state.activity.filter(e => ['open', 'click', 'replied'].includes(e.kind)).slice(0, Math.max(3, Math.min(5, queue.length || 3)));
  $('#recent').innerHTML = shown.length ? shown.map(e => `<li><i class="mark ${e.kind === 'replied' ? 'manual' : e.kind}"></i><div class="main"><button class="open-row" data-detail="${e.message_id}">${escape(e.company || e.recipient)}</button><small>${e.kind === 'open' ? 'Open signal' : e.kind === 'click' ? `Link signal · ${escape(e.link_label || 'tracked link')}` : 'Reply recorded'}</small></div><span class="when">${ago(e.occurred_at)}</span></li>`).join('')
    : '<li class="quiet">No signals in the last 30 days.</li>';

  // Funnel over email sent in the last 30 days; each share is of the sent count.
  const sent = messages.filter(m => m.sent_at && m.sent_at >= Date.now() - 30 * DAY);
  const cells = [['Sent, last 30 days', sent.length], ['With an open signal', sent.filter(m => m.opens > 0).length],
    ['With a link signal', sent.filter(m => m.clicks > 0).length], ['Replied', sent.filter(m => m.status === 'replied').length]];
  $('#funnel').innerHTML = cells.map(([label, value], index) => {
    const share = sent.length ? value / sent.length : 0;
    const waitingOn = sent.filter(live).length;
    return `<div><div class="label">${label}</div><div class="value">${value}${sent.length ? `<small>${index ? `${Math.round(share * 100)}% of sent` : `${waitingOn} awaiting a reply`}</small>` : ''}</div><svg viewBox="0 0 100 4" preserveAspectRatio="none" aria-hidden="true"><rect class="track" width="100" height="4"/><rect class="fill" width="${(share * 100).toFixed(1)}" height="4"/></svg></div>`;
  }).join('');

  renderTable();
  renderFollowups();
}

function renderTable() {
  const query = state.query.trim().toLowerCase();
  const scope = state.messages.filter(m => (!state.mine || mineOnly(m)) &&
    `${m.recipient} ${m.company} ${m.subject} ${m.owner}`.toLowerCase().includes(query));
  // Tab counts follow the current search and "Only mine" scope.
  const tabs = [['all', 'All'], ['active', 'Sent'], ['prepared', 'Not sent yet'], ['replied', 'Replied'], ['archived', 'Archived']];
  $('#tabs').innerHTML = tabs.map(([key, label]) => `<button class="tab" data-filter="${key}" aria-pressed="${state.filter === key}">${label}<span>${key === 'all' ? scope.length : scope.filter(m => m.status === key).length}</span></button>`).join('');
  const visible = scope.filter(m => state.filter === 'all' || m.status === state.filter);
  const byMessage = new Map();
  for (const event of state.activity) byMessage.set(event.message_id, [...(byMessage.get(event.message_id) || []), event]);
  $('#messages').innerHTML = visible.map(m => {
    const status = m.suppressed ? ['suppressed', 'Do not contact'] : [m.status, STATUS[m.status]];
    const action = waiting(m) && mineOnly(m) ? `<button class="button small" data-quick="active" data-id="${m.id}">Mark sent</button>` : '';
    const last = m.last_activity_at ? ago(m.last_activity_at) : '<span class="dash">–</span>';
    return `<tr data-detail="${m.id}">
      <td><div class="cell-main"><button class="open-row" data-detail="${m.id}">${escape(name(m))}</button></div><small>${escape(m.company ? m.recipient : m.subject)}</small><small class="cell-sub">${escape(m.subject)} · ${m.opens} open, ${m.clicks} link${m.last_activity_at ? ` · ${ago(m.last_activity_at)}` : ''}</small></td>
      <td><div class="cell-main">${escape(m.subject)}</div><small>${mineOnly(m) ? 'You' : escape(m.owner.split('@')[0])} · ${m.sent_at ? `sent ${dayName(m.sent_at)}` : `added ${dayName(m.created_at)}`}</small></td>
      <td><span class="pill ${status[0]}">${status[1]}</span>${due(m) ? '<small>Follow-up due</small>' : ''}</td>
      <td>${trail(m, byMessage.get(m.id) || [])}</td>
      <td class="num${m.opens ? '' : ' zero'}">${m.opens}</td><td class="num${m.clicks ? '' : ' zero'}">${m.clicks}</td>
      <td>${last}</td><td>${action}</td></tr>`;
  }).join('');
  $('#table').hidden = !visible.length;
  $('#empty').hidden = visible.length > 0;
  $('#empty').textContent = state.messages.length
    ? `No conversations match${query ? ` “${state.query.trim()}”` : ''} in this view.`
    : 'No conversations yet. Open a draft in Gmail and choose Track sponsor email from the compose add-ons menu.';
}

/* ---------- Follow-ups ---------- */

function renderFollowups() {
  const planned = state.messages.filter(m => live(m) && m.follow_up_at).sort((a, b) => a.follow_up_at - b.follow_up_at);
  const groups = [
    ['Due', planned.filter(due), 'Nothing is due.'],
    ['Coming up', planned.filter(m => !due(m)), 'No follow-ups planned. Open a sent conversation to plan one.'],
    ['Not sent yet', state.messages.filter(waiting), '']
  ];
  const dueCount = groups[0][1].length;
  $('#followups-finding').textContent = dueCount ? `${plural(dueCount, 'conversation has', 'conversations have')} reached the follow-up date across the team.` : 'No follow-up dates have passed. Planned ones are listed below.';
  $('#followups').innerHTML = groups.filter(([, rows, none]) => rows.length || none).map(([title, rows, none]) => `<h2 class="group-title">${title}</h2><section class="panel"><ul class="rows">${rows.length ? rows.map(m => {
    const owned = mineOnly(m);
    const line = m.status === 'prepared' ? `Tracking added ${ago(m.created_at).toLowerCase()} · ${escape(m.subject)}` : `${due(m) ? 'Was due' : 'Due'} ${until(m.follow_up_at)} · ${signalText(m)} · ${owned ? 'You' : escape(m.owner.split('@')[0])}`;
    const action = !owned ? '' : m.status === 'prepared' ? `<button class="button small" data-quick="active" data-id="${m.id}">Mark sent</button>`
      : `<button class="text-button" data-quick="replied" data-id="${m.id}">Got a reply</button><button class="text-button" data-snooze="${m.id}">Snooze 3 days</button>`;
    return `<li><div class="main"><button class="open-row" data-detail="${m.id}">${escape(name(m))}</button><small>${line}</small></div><div class="actions">${action}<button class="button small" data-detail="${m.id}">Open</button></div></li>`;
  }).join('') : `<li class="quiet">${none}</li>`}</ul></section>`).join('');
}

/* ---------- Routing ---------- */

async function setView(view) {
  if (!VIEWS[view] || (['team', 'settings'].includes(view) && !state.user?.admin)) view = 'overview';
  state.view = view;
  document.querySelectorAll('.view').forEach(node => node.hidden = node.id !== `${view}-view`);
  // Keep the visible view first so its h1 is the document's first heading.
  $('#error').after($(`#${view}-view`));
  document.querySelectorAll('.nav-item').forEach(node => {
    if (node.dataset.nav === view) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current');
  });
  $('#topbar-title').textContent = VIEWS[view];
  document.title = `${VIEWS[view]} · Outreach · Team 11096`;
  closeMenu();
  $('#sheet').scrollTop = 0;
  try {
    if (view === 'suppressions') await loadSuppressions();
    if (view === 'team') await loadTeam();
    if (view === 'settings') await loadSettings();
    if (view === 'assistants') await loadTokens();
  } catch (error) { showError(error); }
}
// A second path segment names a section to scroll to, as in #/setup/labels.
async function route() {
  const [view, section] = location.hash.replace(/^#\/?/, '').split('/');
  if ($('#detail-dialog').open) $('#detail-dialog').close();
  await setView(view || 'overview');
  if (section) document.getElementById(section)?.scrollIntoView();
}
function closeMenu() { $('#sidebar').classList.remove('open'); $('#menu').setAttribute('aria-expanded', 'false'); }

/* ---------- Lists on the other views ---------- */

function usage(person) {
  const parts = [person.conversations ? `${plural(person.conversations, 'conversation')}, last tracked ${dayName(person.last_tracked_at)}` : 'No tracked email yet'];
  if (person.tokens) parts.push(`${plural(person.tokens, 'assistant token')}${person.token_used_at ? `, used ${ago(person.token_used_at).toLowerCase()}` : ''}`);
  return parts.join(' · ');
}

async function loadTeam() {
  const result = await api('/api/team');
  const you = address => address === result.you ? ' <em>(you)</em>' : '';
  const admins = result.owners.length + result.members.filter(m => m.role === 'admin').length;
  $('#team-finding').textContent = `${plural(result.owners.length + result.members.length, 'person has', 'people have')} access, ${admins === 1 ? 'one of them an administrator' : `${admins} of them administrators`}.`;
  $('#team-emails').placeholder = `name@${result.domain}, another@${result.domain}`;
  $('#team-list').innerHTML = [
    ...result.owners.map(o => `<li><div class="main"><span>${escape(o.email)}${you(o.email)}</span><small>${escape(usage(o))}</small></div><div class="actions"><span class="pill replied" title="Set in the deployment configuration. Cannot be changed here.">Owner</span></div></li>`),
    ...result.members.map(m => {
      const self = m.email === result.you;
      return `<li><div class="main"><span>${escape(m.email)}${you(m.email)}</span><small>${escape(`${usage(m)} · added by ${m.added_by.split('@')[0]}, ${dayName(m.created_at)}`)}</small></div><div class="actions">
        <select class="small" data-role="${escape(m.email)}" aria-label="Role for ${escape(m.email)}"${self ? ' disabled title="Ask another administrator to change your own access."' : ''}><option value="member"${m.role === 'member' ? ' selected' : ''}>Member</option><option value="admin"${m.role === 'admin' ? ' selected' : ''}>Administrator</option></select>
        ${self ? '' : `<button class="text-button danger" data-remove-member="${escape(m.email)}">Remove</button>`}</div></li>`;
    })
  ].join('');
  $('#team-former').innerHTML = result.former.length ? `<h2 class="group-title">No longer on the team</h2><section class="panel"><ul class="rows">${result.former.map(f =>
    `<li><div class="main"><span>${escape(f.email)}</span><small>${plural(f.conversations, 'conversation')} still on record. Open one to archive it or stop its tracking.</small></div><div class="actions"><button class="button small" data-search="${escape(f.email)}">Show them</button></div></li>`).join('')}</ul></section>` : '';
}

/* ---------- Settings ---------- */

const AUDIT = {'team.add': 'Added to the team', 'team.remove': 'Removed from the team', 'team.role': 'Changed a role', 'token.revoke': 'Revoked an assistant token',
  'settings.link_hosts': 'Changed link destinations', 'settings.retention': 'Changed record retention', 'suppression.remove': 'Removed from do-not-contact',
  'conversation.archive': 'Archived a teammate’s conversation', 'conversation.stop_tracking': 'Stopped tracking a teammate’s conversation'};

function syncHosts() { $('#hosts-list').disabled = $('#hosts-form').elements.mode.value !== 'listed'; }

async function loadSettings() {
  const [settings, tokens, overview] = await Promise.all([api('/api/admin/settings'), api('/api/admin/tokens'), api('/api/admin/overview')]);
  const any = settings.linkHosts.split(',').includes('*');
  $('#hosts-form').elements.mode.value = any ? 'any' : 'listed';
  $('#hosts-list').value = any ? '' : settings.linkHosts.split(',').filter(Boolean).join('\n');
  $('#hosts-source').textContent = settings.linkHostsSource === 'default' ? 'Using the deployment default.' : '';
  syncHosts();
  const [min, max] = settings.retentionRange;
  Object.assign($('#retention-input'), {min, max, value: settings.retentionDays});
  $('#retention-hint').textContent = `Between ${min} and ${max} days. ${overview.lastCleanupAt ? `Cleanup last ran ${ago(overview.lastCleanupAt).toLowerCase()}` : 'Cleanup has not run yet'}; it runs once a day.`;
  $('#retention-days').textContent = settings.retentionDays;

  $('#all-tokens').innerHTML = tokens.tokens.length ? tokens.tokens.map(t => `<li><div class="main"><span>${escape(t.name)}</span><small>${escape(t.owner)} · created ${dayName(t.created_at)} · ${t.last_used_at ? `last used ${ago(t.last_used_at).toLowerCase()}` : 'never used'}</small></div><div class="actions"><button class="text-button danger" data-revoke-any="${t.id}" data-name="${escape(t.name)}" data-owner="${escape(t.owner)}">Revoke</button></div></li>`).join('')
    : '<li class="quiet">Nobody has created a token.</li>';

  const {counts, config} = overview;
  const light = (on, yes, no) => `<span class="state${on ? ' on' : ''}">${on ? yes : no}</span>`;
  const facts = [
    ['Dashboard', escape(new URL(config.publicOrigin).host)],
    ['Tracking links', escape(new URL(config.trackingOrigin).host)],
    ['Team domain', `@${escape(config.domain)}`],
    ['Owners', escape(config.owners.join(', ') || 'None set')],
    ['Gmail add-on sign-in', light(config.addon, 'Connected', 'Not configured')],
    ['Dashboard sign-in', light(config.access, 'Cloudflare Access', 'Not configured')],
    ['SMTP2GO events', light(config.webhook, 'Receiving', 'Not connected (optional)')],
    ['Stored', `${plural(counts.conversations, 'conversation')}, ${plural(counts.events, 'timeline entry', 'timeline entries')}, ${plural(counts.links, 'tracked link')}`],
    ['Do not contact', plural(counts.suppressions, 'address', 'addresses')],
    ['Oldest record', counts.oldest_conversation_at ? dayName(counts.oldest_conversation_at) : 'None'],
    ['Latest signal', counts.latest_event_at ? ago(counts.latest_event_at) : 'None']
  ];
  $('#system').innerHTML = facts.map(([label, value]) => `<dt>${label}</dt><dd>${value}</dd>`).join('');

  $('#audit').innerHTML = overview.audit.length ? overview.audit.map(entry => `<li><div class="main"><span>${escape(AUDIT[entry.action] || entry.action)}</span><small>${escape([entry.target, entry.detail].filter(Boolean).join(' · ') || '–')}</small></div><span class="when">${escape(entry.actor.split('@')[0])} · ${dateTime(entry.created_at)}</span></li>`).join('')
    : '<li class="quiet">No changes recorded yet.</li>';
}

async function loadSuppressions() {
  const result = await api('/api/suppressions');
  $('#suppressions').innerHTML = result.suppressions.length ? result.suppressions.map(s => `<li><div class="main"><span>${escape(s.recipient)}</span><small>${escape(s.reason)}</small></div><span class="when">${dayName(s.created_at)}</span>${state.user?.admin ? `<div class="actions"><button class="text-button danger" data-unsuppress="${escape(s.recipient)}">Remove</button></div>` : ''}</li>`).join('')
    : '<li class="quiet">No addresses on the list. Add past opt-outs and bounces before starting outreach.</li>';
}

async function loadTokens() {
  const result = await api('/api/tokens');
  $('#mcp-endpoint').value = result.endpoint;
  $('#tokens').innerHTML = result.tokens.length ? result.tokens.map(t => `<li><div class="main"><span>${escape(t.name)}</span><small>Created ${dayName(t.created_at)} · ${t.last_used_at ? `last used ${ago(t.last_used_at).toLowerCase()}` : 'never used'}</small></div><div class="actions"><button class="text-button danger" data-revoke="${t.id}" data-name="${escape(t.name)}">Revoke</button></div></li>`).join('')
    : '<li class="quiet">No tokens yet.</li>';
}

/* ---------- Conversation detail ---------- */

const EVENT = {open: 'Open signal', click: 'Link signal', marked_sent: 'Marked sent', sent: 'Sent', auto_reply: 'Automatic reply', delayed: 'Delivery delayed', replied: 'Reply recorded', archived: 'Archived', delivered: 'Delivered', bounce: 'Bounced', spam: 'Spam complaint', unsubscribe: 'Unsubscribed', processed: 'Accepted by provider', reject: 'Rejected', resubscribe: 'Resubscribe reported'};
const CONFIDENCE = {unverified: '', proxy: 'Through a mail image proxy', automated: 'Automated, not counted', preview: 'Before it was sent, not counted', manual: 'Recorded by the sender', provider: 'Reported by SMTP2GO', gmail: 'Found in Gmail'};

async function showDetail(id) {
  try {
    const result = await api(`/api/messages/${id}`);
    const m = state.detail = result.message;
    const owned = mineOnly(m);
    const status = m.suppressed ? ['suppressed', 'Do not contact'] : [m.status, STATUS[m.status]];
    const linkNames = Object.fromEntries(result.links.map(l => [l.id, l.label || l.destination]));
    const facts = [m.sent_at ? `Sent ${dateTime(m.sent_at)}` : `Tracking added ${dateTime(m.created_at)}`, signalText(m)];
    if (m.automated) facts.push(`${plural(m.automated, 'scanner request')} ignored`);
    if (m.previews) facts.push(`${plural(m.previews, 'request')} before sending, not counted`);
    const notes = [];
    if (m.status === 'prepared' && !m.suppressed) notes.push('Opens and clicks start counting once this is sent. The Gmail add-on finds it in Sent on its own. Mark sent is only needed if it doesn’t.');
    if (!m.tracking_enabled && m.status !== 'archived') notes.push('Tracking is off for this conversation. Its links still work.');
    if (m.suppressed) notes.push('This address is on the do-not-contact list.');
    const override = !owned && state.user.admin && m.status !== 'archived';
    if (!owned) notes.push(override ? `${m.owner} tracked this email. As an administrator you can archive it or stop its tracking; only they can change anything else.` : `Only ${m.owner} can change this conversation.`);
    const primary = m.status === 'prepared' && !m.suppressed ? '<button class="button primary" data-status="active">Mark sent</button>'
      : m.status === 'active' ? '<button class="button primary" data-status="replied">Got a reply</button>' : '';
    const local = m.follow_up_at ? new Date(m.follow_up_at - new Date(m.follow_up_at).getTimezoneOffset() * 60000).toISOString().slice(0, 16) : '';
    $('#detail-content').innerHTML = `<h2 id="detail-title">${escape(name(m))}</h2>
      <p class="detail-sub">${escape(m.subject)} · ${escape(m.recipient)}</p>
      <div class="detail-state"><span class="pill ${status[0]}">${status[1]}</span><span>${facts.map(escape).join(' · ')}</span></div>
      ${notes.map(note => `<p class="detail-note">${escape(note)}</p>`).join('')}
      ${owned || override ? `<div class="detail-actions">${owned ? primary : ''}${m.status !== 'archived' ? '<button class="text-button" data-status="archived">Archive</button>' : ''}${m.tracking_enabled && m.status !== 'archived' ? '<button class="text-button" id="disable-tracking">Stop tracking</button>' : ''}</div>` : ''}
      ${owned && m.status === 'active' ? `<h3>Follow-up</h3>
        <p class="followup-now">${m.follow_up_at ? `Planned for ${dateTime(m.follow_up_at)} (${until(m.follow_up_at)}).` : 'None planned.'}</p>
        <div class="presets"><button class="button" data-followup="3">In 3 days</button><button class="button" data-followup="7">In a week</button><button class="button" data-followup="14">In 2 weeks</button>
        <input id="followup-date" type="datetime-local" value="${local}" aria-label="Follow-up date and time"><button class="button" id="save-followup">Set date</button>${m.follow_up_at ? '<button class="text-button" data-followup="clear">Clear</button>' : ''}</div>` : ''}
      <h3>Tracked links</h3>
      ${result.links.length ? `<table class="kv"><tbody>${result.links.map(l => `<tr><td>${escape(l.label)}<small>${escape(l.destination)}</small></td><td class="num">${plural(l.clicks, 'signal')}</td></tr>`).join('')}</tbody></table>` : '<p class="detail-note">No tracked links in this email.</p>'}
      <h3>Timeline <a class="text-link label-help" href="#/setup/labels">What these mean</a></h3>
      <ul class="timeline">${result.events.length ? result.events.map(e => {
        const mark = e.kind === 'open' || e.kind === 'click' ? e.kind : 'manual';
        const sub = [CONFIDENCE[e.confidence], e.link_id ? (linkNames[e.link_id] || 'Link no longer available') : '', e.confidence === 'manual' ? '' : e.detail].filter(Boolean).join(' · ');
        return `<li><i class="mark ${mark}"></i><div>${escape(EVENT[e.kind] || e.kind)}${sub ? `<small>${escape(sub)}</small>` : ''}</div><time>${dateTime(e.occurred_at)}</time></li>`;
      }).join('') : '<li><i class="mark manual"></i><div>Nothing yet<small>Signals and status changes appear here.</small></div></li>'}</ul>`;
    if (!$('#detail-dialog').open) $('#detail-dialog').showModal();
  } catch (error) { showError(error); }
}

async function patch(id, body, done) {
  try {
    await api(`/api/messages/${id}`, {method: 'PATCH', body: JSON.stringify(body)});
    await refresh();
    if ($('#detail-dialog').open && state.detail?.id === id) await showDetail(id);
    toast(done);
  } catch (error) { toast(error.message); }
}
const STATUS_DONE = {active: 'Marked sent. Opens and clicks count from now.', replied: 'Reply recorded.', archived: 'Archived. Its links still work.'};

/* ---------- Events ---------- */

document.addEventListener('click', async event => {
  const target = event.target.closest('button, tr[data-detail]');
  if (!target) return;
  const data = target.dataset;
  if (data.filter) { state.filter = data.filter; renderTable(); }
  else if (data.quick) { target.disabled = true; await patch(data.id, {status: data.quick}, STATUS_DONE[data.quick]); }
  else if (data.snooze) await patch(data.snooze, {follow_up_at: Date.now() + 3 * DAY}, 'Follow-up moved 3 days out.');
  else if (data.status) {
    if (data.status === 'archived' && !await ask('Archive this conversation? Tracking stops and it cannot be reopened. Links keep working.', 'Archive')) return;
    await patch(state.detail.id, {status: data.status}, STATUS_DONE[data.status]);
  }
  else if (data.followup) {
    const value = data.followup === 'clear' ? null : new Date(startOfDay(Date.now()) + Number(data.followup) * DAY).setHours(9);
    await patch(state.detail.id, {follow_up_at: value}, value ? `Follow-up planned for ${dayName(value)}.` : 'Follow-up cleared.');
  }
  else if (target.id === 'save-followup') {
    const value = $('#followup-date').value;
    if (!value) { toast('Pick a date and time first.'); return; }
    await patch(state.detail.id, {follow_up_at: new Date(value).getTime()}, `Follow-up planned for ${dayName(new Date(value))}.`);
  }
  else if (target.id === 'disable-tracking') {
    if (await ask('Stop counting opens and clicks for this conversation? Its links keep working.', 'Stop tracking')) await patch(state.detail.id, {tracking_enabled: false}, 'Tracking stopped.');
  }
  else if (data.copy) {
    const field = $(data.copy);
    try { await navigator.clipboard.writeText(field.value); toast('Copied.'); }
    catch { field.select(); toast('Press Ctrl or Cmd + C to copy.'); }
  }
  else if (data.removeMember) {
    if (!await ask(`Remove ${data.removeMember}? They lose Gmail add-on access and their assistant tokens stop working.`, 'Remove')) return;
    try { await api(`/api/team/${encodeURIComponent(data.removeMember)}`, {method: 'DELETE'}); await loadTeam(); toast('Removed. Their access and tokens are gone.'); } catch (error) { showError(error); }
  }
  else if (data.revokeAny) {
    if (!await ask(`Revoke “${data.name}”, owned by ${data.owner}? Anything using it stops working.`)) return;
    try { await api(`/api/admin/tokens/${data.revokeAny}`, {method: 'DELETE'}); await loadSettings(); toast('Token revoked.'); } catch (error) { showError(error); }
  }
  else if (data.search !== undefined) {
    $('#search').value = state.query = data.search; state.filter = 'all'; state.mine = $('#mine').checked = false;
    location.hash = '#/'; renderTable();
  }
  else if (data.unsuppress) {
    if (!await ask(`Remove ${data.unsuppress} from the do-not-contact list? Tracking already turned off for this address stays off.`)) return;
    try { await api(`/api/suppressions/${encodeURIComponent(data.unsuppress)}`, {method: 'DELETE'}); await refresh(); await loadSuppressions(); toast('Removed from the list.'); } catch (error) { showError(error); }
  }
  else if (data.revoke) {
    if (!await ask(`Revoke “${data.name}”? Anything using it stops working.`)) return;
    try { await api(`/api/tokens/${data.revoke}`, {method: 'DELETE'}); await loadTokens(); toast('Token revoked.'); } catch (error) { showError(error); }
  }
  else if (data.detail) await showDetail(data.detail);
});

$('#search').addEventListener('input', event => {
  state.query = event.target.value;
  if (state.view !== 'overview') location.hash = '#/';
  renderTable();
});
$('#mine').addEventListener('change', event => { state.mine = event.target.checked; renderTable(); });
$('#refresh').addEventListener('click', refresh);
$('#menu').addEventListener('click', () => $('#menu').setAttribute('aria-expanded', String($('#sidebar').classList.toggle('open'))));
$('#close-detail').addEventListener('click', () => $('#detail-dialog').close());
$('#detail-dialog').addEventListener('click', event => { if (event.target === $('#detail-dialog')) $('#detail-dialog').close(); });
window.addEventListener('hashchange', route);
// Signals arrive while the tab sits in the background; catch up when it returns.
document.addEventListener('visibilitychange', () => { if (!document.hidden && state.user && Date.now() - state.refreshedAt > 60000) refresh(); });

function form(selector, handler) {
  $(selector).addEventListener('submit', async event => {
    event.preventDefault();
    const node = event.currentTarget;
    const submit = node.querySelector('button[type=submit]');
    submit.disabled = true;
    try { await handler(Object.fromEntries(new FormData(node)), node); $('#error').hidden = true; }
    catch (error) { showError(error); }
    finally { submit.disabled = false; }
  });
}
form('#suppression-form', async (data, node) => {
  await api('/api/suppressions', {method: 'POST', body: JSON.stringify(data)});
  node.reset(); await refresh(); toast('Added to the do-not-contact list.');
});
form('#team-form', async (data, node) => {
  const emails = data.emails.split(/[\s,;]+/).filter(Boolean);
  const {added} = await api('/api/team', {method: 'POST', body: JSON.stringify({emails, role: data.role})});
  node.reset(); await loadTeam();
  toast(added ? `${plural(added, 'person', 'people')} added${added < emails.length ? '; the rest already had access' : ''}.` : 'Already on the team. Nothing changed.');
});
form('#hosts-form', async data => {
  await api('/api/admin/settings', {method: 'PUT', body: JSON.stringify({linkHosts: data.mode === 'any' ? '*' : data.hosts || ''})});
  await loadSettings(); toast('Link destinations saved.');
});
form('#retention-form', async data => {
  await api('/api/admin/settings', {method: 'PUT', body: JSON.stringify({retentionDays: Number(data.days)})});
  state.user.retentionDays = Number(data.days);
  await loadSettings(); toast('Retention saved. It applies at the next daily cleanup.');
});
$('#hosts-form').addEventListener('change', syncHosts);
// Role changes save as soon as they are picked; a refusal puts the old role back.
document.addEventListener('change', async event => {
  const select = event.target.closest('select[data-role]');
  if (!select) return;
  const admin = select.value === 'admin';
  try {
    if (admin && !await ask(`Make ${select.dataset.role} an administrator? They will be able to add and remove people and change settings.`)) return await loadTeam();
    await api(`/api/team/${encodeURIComponent(select.dataset.role)}`, {method: 'PATCH', body: JSON.stringify({role: select.value})});
    toast(admin ? 'Now an administrator.' : 'Now a member.');
    $('#error').hidden = true;
  } catch (error) { showError(error); }
  await loadTeam().catch(showError);
});
form('#token-form', async (data, node) => {
  const created = await api('/api/tokens', {method: 'POST', body: JSON.stringify(data)});
  node.reset();
  $('#token-secret').value = created.token;
  $('#token-command').value = `claude mcp add --transport http outreach ${created.endpoint} --header "Authorization: Bearer ${created.token}"`;
  $('#token-created').hidden = false;
  await loadTokens();
});

$('#demo').addEventListener('click', async () => {
  if (!state.user?.local) return;
  const button = $('#demo');
  button.disabled = true;
  try {
    const id = crypto.randomUUID();
    const created = await api('/api/messages', {method: 'POST', body: JSON.stringify({id, recipient: `contact-${id.slice(0, 4)}@fictional-sponsor.example`, company: 'Example sponsor', subject: 'A partnership for our next season'})});
    const link = await api(`/api/messages/${id}/links`, {method: 'POST', body: JSON.stringify({label: 'Sponsorship information', destination: 'https://sponsor.frc11096.org/'})});
    await api(`/api/messages/${id}`, {method: 'PATCH', body: JSON.stringify({status: 'active', follow_up_at: Date.now() - DAY})});
    await fetch(new DOMParser().parseFromString(created.pixelHtml, 'text/html').querySelector('img').src);
    // A HEAD verifies the redirect without following it or creating a fake click.
    await fetch(link.trackedUrl, {method: 'HEAD', redirect: 'manual'});
    await refresh();
    toast('Example added with one real test image request. No email was sent.');
  } catch (error) { showError(error); }
  finally { button.disabled = false; }
});

try {
  state.user = await api('/api/me');
  const handle = state.user.email.split('@')[0];
  $('#account-name').textContent = handle;
  $('#account-email').textContent = state.user.email;
  $('#account-initial').textContent = handle.slice(0, 1);
  $('#compose-gmail').href = `https://mail.google.com/mail/?authuser=${encodeURIComponent(state.user.email)}#inbox?compose=new`;
  $('#local-banner').hidden = !state.user.local;
  $('#team-nav').hidden = $('#settings-nav').hidden = !state.user.admin;
  if (state.user.retentionDays) $('#retention-days').textContent = state.user.retentionDays;
  if (state.user.trackingOrigin) $('#tracking-host').textContent = new URL(state.user.trackingOrigin).host;
  $('#build-info').textContent = buildText(state.user.build);
  await route();
  await refresh();
} catch (error) { showError(error); $('#account-name').textContent = 'Sign-in required'; }
