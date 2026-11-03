const $ = (selector) => document.querySelector(selector);
const state = {messages: [], filter: 'all', query: '', user: null, view: 'overview', detail: null};
const escape = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const date = value => value ? new Date(value).toLocaleString(undefined, {month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}) : 'No activity yet';
const relative = value => {
  if (!value) return 'No activity yet';
  const minutes = Math.max(0, Math.floor((Date.now() - value) / 60000));
  if (minutes < 1) return 'Just now';
  if (minutes < 60) return `${minutes}m ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)}h ago`;
  return new Date(value).toLocaleDateString(undefined, {month:'short',day:'numeric'});
};
const due = message => message.status === 'active' && !message.suppressed && message.follow_up_at && message.follow_up_at <= Date.now();
let toastTimer;

async function api(path, options = {}) {
  const response = await fetch(path, {...options, headers: {'Content-Type': 'application/json', 'X-Outreach-Action': '1', ...options.headers}});
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'Request failed.');
  return result;
}
function showError(error) { $('#error').textContent = error.message; $('#error').hidden = false; }
function toast(text) { clearTimeout(toastTimer); $('#toast').textContent = text; $('#toast').hidden = false; toastTimer = setTimeout(() => $('#toast').hidden = true, 5000); }

async function refresh() {
  $('#refresh').disabled = true;
  try {
    const result = await api('/api/messages');
    state.messages = result.messages;
    render();
    if (state.view === 'suppressions') await loadSuppressions();
    $('#last-refreshed').textContent = `Updated ${new Date().toLocaleTimeString(undefined, {hour:'numeric',minute:'2-digit'})}`;
    $('#error').hidden = true;
  } catch (error) { showError(error); }
  finally { $('#refresh').disabled = false; }
}

function render() {
  const messages = state.messages;
  $('#metric-active').textContent = messages.filter(m => m.status === 'active' && !m.suppressed).length;
  $('#metric-opens').textContent = messages.filter(m => m.opens > 0).length;
  $('#metric-clicks').textContent = messages.filter(m => m.clicks > 0).length;
  $('#metric-due').textContent = messages.filter(due).length;
  $('#due-badge').textContent = messages.filter(due).length;
  const visible = messages.filter(m => (state.filter === 'all' || m.status === state.filter) &&
    `${m.recipient} ${m.company} ${m.subject}`.toLowerCase().includes(state.query.toLowerCase()));
  $('#message-count').textContent = `${visible.length} ${visible.length === 1 ? 'message' : 'messages'}`;
  $('#messages').innerHTML = visible.map(m => `<tr>
    <td><div class="sponsor-cell"><span class="company-icon">${escape((m.company || m.recipient).slice(0,2).toUpperCase())}</span><div>${escape(m.company || 'Sponsor contact')}<small>${escape(m.recipient)}</small></div></div></td>
    <td><div class="row-title">${escape(m.subject)}</div><small>${m.source === 'gmail' ? 'Google Workspace' : 'SMTP2GO'} · ${escape(m.owner.split('@')[0])}</small></td>
    <td><span class="status ${m.suppressed ? 'suppressed' : m.status}">${m.suppressed ? 'Do not contact' : escape(m.status[0].toUpperCase() + m.status.slice(1))}</span></td>
    <td class="signals"><span title="Open signals">◉ ${m.opens}</span><span title="Link signals">↗ ${m.clicks}</span></td>
    <td><span class="muted">${relative(m.last_activity_at)}</span>${due(m) ? '<small>Follow-up due</small>' : ''}</td>
    <td><button class="open-row" data-detail="${m.id}" aria-label="View ${escape(m.company || m.recipient)}">→</button></td></tr>`).join('');
  $('#empty').hidden = visible.length > 0;
  if (!visible.length && messages.length) {
    $('#empty h3').textContent = 'No conversations match this view.';
    $('#empty p').textContent = 'Try another filter or search term.';
  } else {
    $('#empty h3').textContent = 'Your first conversation starts in Gmail.';
    $('#empty p').textContent = 'Open a draft, add one sponsor recipient, and choose “Track sponsor email” from the compose add-ons menu.';
  }
  const followups = messages.filter(m => m.status === 'active' && !m.suppressed && m.follow_up_at).sort((a,b) => a.follow_up_at - b.follow_up_at);
  $('#followups').innerHTML = followups.length ? followups.map(m => `<div class="followup-row"><div>${escape(m.company || m.recipient)}<small>${escape(m.subject)}<br>${due(m) ? 'Due' : 'Scheduled'} ${date(m.follow_up_at)}</small></div><button data-detail="${m.id}">Review conversation →</button></div>`).join('') : '<div class="simple-row"><div>No follow-ups scheduled.<small>Open a conversation to set its next follow-up date.</small></div></div>';
}

async function setView(view) {
  state.view = view;
  document.querySelectorAll('.view').forEach(node => node.hidden = node.id !== `${view}-view`);
  document.querySelectorAll('.nav-item').forEach(node => {
    node.classList.toggle('selected', node.dataset.view === view);
    if (node.dataset.view === view) node.setAttribute('aria-current', 'page'); else node.removeAttribute('aria-current');
  });
  $('#breadcrumb').textContent = {overview:'Overview',followups:'Follow-ups',suppressions:'Do not contact',team:'Team access',setup:'Workspace setup'}[view];
  if (view === 'suppressions') { try { await loadSuppressions(); } catch (error) { showError(error); } }
  if (view === 'team') { try { await loadTeam(); } catch (error) { showError(error); } }
}

async function loadTeam() {
  const result = await api('/api/team');
  const rows = [...result.admins.map(email => ({email, note: 'Administrator'})), ...result.members.map(m => ({email: m.email, note: `Added by ${m.added_by} · ${date(m.created_at)}`, removable: true}))];
  $('#team-list').innerHTML = rows.map(r => `<div class="simple-row"><div>${escape(r.email)}<small>${escape(r.note)}</small></div>${r.removable ? `<button class="secondary-button" data-remove-member="${escape(r.email)}">Remove</button>` : ''}</div>`).join('');
}
$('#team-list').addEventListener('click', async event => {
  const email = event.target.dataset?.removeMember;
  if (!email || !confirm(`Remove ${email}? They will lose Gmail add-on access.`)) return;
  try { await api(`/api/team/${encodeURIComponent(email)}`, {method:'DELETE'}); await loadTeam(); toast('Teammate removed.'); } catch (error) { showError(error); }
});
$('#team-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    await api('/api/team', {method:'POST',body:JSON.stringify(Object.fromEntries(new FormData(form)))});
    form.reset(); await loadTeam(); toast('Teammate added. They can now install the Gmail add-on.');
  } catch (error) { showError(error); }
  finally { submit.disabled = false; }
});

async function loadSuppressions() {
  const result = await api('/api/suppressions');
  $('#suppressions').innerHTML = result.suppressions.length ? result.suppressions.map(s => `<div class="simple-row"><div>${escape(s.recipient)}<small>${escape(s.reason)}</small></div><span class="muted">${date(s.created_at)}</span></div>`).join('') : '<div class="simple-row"><div>No addresses on the list.<small>Add prior rejections and opt-outs before starting outreach.</small></div></div>';
}

async function showDetail(id) {
  try {
    const result = await api(`/api/messages/${id}`);
    state.detail = result.message;
    const m = result.message;
    const owned = m.owner === state.user.email;
    const labels = {open:'Open signal',click:'Link request',marked_sent:'Marked sent',replied:'Reply recorded',archived:'Archived',delivered:'Delivery confirmed',bounce:'Bounce',spam:'Spam complaint',unsubscribe:'Unsubscribe',processed:'Processing',reject:'Rejected',resubscribe:'Resubscribe reported'};
    const localDate = m.follow_up_at ? new Date(m.follow_up_at - new Date(m.follow_up_at).getTimezoneOffset() * 60000).toISOString().slice(0,16) : '';
    const linkNames = Object.fromEntries(result.links.map(l => [l.id, l.label || l.destination]));
    $('#detail-content').innerHTML = `<h2>${escape(m.company || m.recipient)}</h2><p>${escape(m.subject)}<br>${escape(m.recipient)} · ${escape(m.owner)}</p>
      <div class="detail-meta"><span>${escape(m.status)}</span><span>${m.opens} open signals</span><span>${m.clicks} click signals</span><span>${m.automated} known scanner requests</span></div>
      <p>${m.source === 'gmail' ? 'Sent and replied statuses are recorded by the sender. Gmail delivery is not verified.' : 'Delivery events are reported by SMTP2GO.'} ${m.tracking_enabled ? '' : 'Tracking is disabled.'} ${m.suppressed ? 'This address is on the do-not-contact list.' : ''}</p>
      ${owned ? `<div class="detail-actions">${m.status === 'prepared' && !m.suppressed ? '<button class="secondary-button" data-status="active">I sent this in Gmail</button>' : ''}${m.status === 'active' ? '<button class="secondary-button" data-status="replied">Record a reply</button>' : ''}${m.status !== 'archived' ? '<button class="secondary-button" data-status="archived">Archive</button>' : ''}${m.tracking_enabled ? '<button class="secondary-button" id="disable-tracking">Disable tracking</button>' : ''}</div>
      <label class="detail-field">Next follow-up<input id="followup-date" type="datetime-local" value="${localDate}"></label><button id="save-followup" class="secondary-button">Save follow-up date</button>` : '<p>Only the sender can change this conversation.</p>'}
      <h3 class="timeline-heading">Tracked links</h3><ul class="tracked-links">${result.links.length ? result.links.map(l => `<li>${escape(l.label)}<span>${escape(l.destination)}</span></li>`).join('') : '<li class="muted">No tracked links</li>'}</ul>
      <h3 class="timeline-heading">Activity timeline</h3><ul class="timeline">${result.events.length ? result.events.map(e => `<li>${escape(labels[e.kind] || e.kind)}<small>${date(e.occurred_at)} · ${escape({unverified:'Unverified request',proxy:'Image proxy; human open unconfirmed',automated:'Known automation; excluded from totals',preview:'Draft preview; excluded from totals',manual:'Manual record',provider:'Provider report'}[e.confidence])}${e.link_id ? `<br>${escape(linkNames[e.link_id] || 'Link no longer available')}` : ''}${e.detail ? `<br>${escape(e.detail)}` : ''}</small></li>`).join('') : '<li>No activity yet.<small>Pixel and link requests will appear here.</small></li>'}</ul>`;
    if (!$('#detail-dialog').open) $('#detail-dialog').showModal();
  } catch (error) { showError(error); }
}

async function updateDetail(body) {
  try {
    await api(`/api/messages/${state.detail.id}`, {method:'PATCH', body:JSON.stringify(body)});
    await refresh();
    await showDetail(state.detail.id);
    toast('Conversation updated.');
  } catch (error) { toast(error.message); }
}

document.addEventListener('click', async event => {
  const target = event.target.closest('button');
  if (!target) return;
  if (target.dataset.view) await setView(target.dataset.view);
  if (target.dataset.filter) {
    state.filter = target.dataset.filter;
    document.querySelectorAll('.filter').forEach(node => node.classList.toggle('active', node === target));
    render();
  }
  if (target.dataset.detail) await showDetail(target.dataset.detail);
  if (target.dataset.status) await updateDetail({status:target.dataset.status});
  if (target.id === 'disable-tracking') await updateDetail({tracking_enabled:false});
  if (target.id === 'save-followup') {
    const value = $('#followup-date').value;
    await updateDetail({follow_up_at:value ? new Date(value).getTime() : null});
  }
});
$('#search').addEventListener('input', event => { state.query = event.target.value; render(); });
$('#refresh').addEventListener('click', refresh);
$('#close-detail').addEventListener('click', () => $('#detail-dialog').close());
$('#detail-dialog').addEventListener('click', event => { if (event.target === $('#detail-dialog')) $('#detail-dialog').close(); });
$('#suppression-form').addEventListener('submit', async event => {
  event.preventDefault();
  const form = event.currentTarget;
  const submit = form.querySelector('button');
  submit.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(form));
    await api('/api/suppressions', {method:'POST',body:JSON.stringify(data)});
    form.reset(); await refresh(); toast('Added to the team’s do-not-contact list.');
  } catch (error) { showError(error); }
  finally { submit.disabled = false; }
});
$('#demo').addEventListener('click', async () => {
  if (!state.user?.local) return;
  const button = $('#demo');
  button.disabled = true;
  try {
    const id = '11096000-0000-4000-8000-000000000001';
    if (state.messages.some(message => message.id === id)) { toast('The local example already exists.'); return; }
    const created = await api('/api/messages', {method:'POST',body:JSON.stringify({id, recipient:'sponsor@example.com',company:'Example sponsor · local demo',subject:'A partnership for our next season'})});
    const link = await api(`/api/messages/${id}/links`, {method:'POST',body:JSON.stringify({label:'Sponsorship information',destination:'https://sponsor.frc11096.org/'})});
    await api(`/api/messages/${id}`, {method:'PATCH',body:JSON.stringify({status:'active',follow_up_at:Date.now()-86400000})});
    const imageUrl = new DOMParser().parseFromString(created.pixelHtml, 'text/html').querySelector('img').src;
    await fetch(imageUrl);
    // A HEAD verifies the redirect without following it or creating a fake click.
    await fetch(link.trackedUrl, {method:'HEAD',redirect:'manual'});
    await refresh();
    toast('Local example created. One real test pixel request; no email was sent.');
  } catch (error) { showError(error); }
  finally { button.disabled = false; }
});

try {
  state.user = await api('/api/me');
  $('#account-email').textContent = state.user.email;
  $('#compose-gmail').href = `https://mail.google.com/mail/?authuser=${encodeURIComponent(state.user.email)}#inbox?compose=new`;
  $('#local-banner').hidden = !state.user.local;
  $('#team-nav').hidden = !state.user.admin;
  await refresh();
} catch (error) { showError(error); $('#account-email').textContent = 'Sign-in required'; }
