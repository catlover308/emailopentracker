/**
 * Native Gmail add-on. It reads this account's drafts and sent mail only to add
 * tracking to a draft and to notice sending, replies and bounces. It never
 * sends mail, and no message content leaves Gmail: the tracking service gets
 * IDs, times and the kind of thing found.
 */
function onHome() {
  try {
    var hourly = ensureSyncTrigger_();
    // A quick pass so the card is current. The hourly check does the rest.
    try { syncGmail_(Date.now() + 12000); } catch (error) { console.warn('Gmail check failed: ' + error.message); }
    var messages = api_('get', '/api/messages?mine=1').messages;
    var waiting = messages.filter(function (message) { return message.status === 'prepared' && message.tracking_enabled; }).slice(0, 6);
    var recent = messages.filter(function (message) { return message.status === 'active' || message.status === 'replied'; }).slice(0, 8);
    var builder = CardService.newCardBuilder()
      .setHeader(CardService.newCardHeader().setTitle('11096 Outreach').setSubtitle('Sponsor conversations, in Gmail'));
    var drafts = untrackedDrafts_(5);
    if (drafts.length) {
      var draftSection = CardService.newCardSection().setHeader('Track a draft')
        .addWidget(paragraph_('Turns every link to an approved site into a tracked link and adds open tracking. <b>Close the draft first</b>, or Gmail may keep the old version.'));
      drafts.forEach(function (draft) {
        draftSection.addWidget(CardService.newDecoratedText()
          .setTopLabel(escape_(draft.to)).setText(escape_(draft.subject || '(no subject)')).setWrapText(true)
          .setButton(button_('Track this draft', 'trackDraft', {draft: draft.id})));
      });
      builder.addSection(draftSection);
    }
    if (waiting.length) {
      var todo = CardService.newCardSection().setHeader('Waiting to be sent')
        .addWidget(paragraph_('Each one is marked sent on its own once it shows up in your Sent mail. Use Mark sent only if that doesn’t happen.'));
      waiting.forEach(function (message) {
        todo.addWidget(CardService.newDecoratedText()
          .setTopLabel(escape_(message.company || message.recipient))
          .setText(escape_(message.subject)).setWrapText(true)
          .setBottomLabel(escape_('Prepared ' + ago_(message.created_at) + (message.previews ? ' · ' + message.previews + ' request(s) before sending, not counted' : '')))
          .setButton(button_('Mark sent', 'markSent', {id: message.id})));
      });
      builder.addSection(todo);
    }
    var section = CardService.newCardSection().setHeader('Recent');
    if (!recent.length) {
      section.addWidget(paragraph_(waiting.length ? 'No sent emails yet.' : 'To track an email, save a draft and press <b>Track this draft</b> here, or choose <b>Track sponsor email</b> from the compose add-ons menu.'));
    }
    recent.forEach(function (message) {
      var text = CardService.newDecoratedText()
        .setTopLabel(escape_(message.company || message.recipient))
        .setText(escape_(message.subject)).setWrapText(true)
        .setBottomLabel(escape_((message.status === 'replied' ? 'Replied' : 'Sent') + ' · ' + message.opens + ' open signals · ' + message.clicks + ' link signals'));
      if (message.status === 'active') text.setButton(button_('Got a reply', 'markReplied', {id: message.id}));
      section.addWidget(text);
    });
    section.addWidget(paragraph_(hourly
      ? 'Replies, automatic replies and bounces are picked up from Gmail every hour.'
      : 'Replies, automatic replies and bounces are picked up from Gmail when you open this panel.'))
      .addWidget(button_('Check Gmail now', 'checkGmail'))
      .addWidget(dashboardButton_());
    return builder.addSection(section).build();
  } catch (error) { return errorCard_(error); }
}

/**
 * One card does everything: pick what to add, press its button. Tracking is
 * registered on the first insert, so there is no separate "prepare" step.
 */
function onCompose(e) {
  try {
    var draft = draftRecipients_(e);
    var recipient = draft.primary;
    var group = draft.count > 1 ? draft.key : '';
    // Every compose card gets a separate ID. Never use one global "current draft"
    // property: two compose windows would attach tracking to the wrong person.
    var params = {id: Utilities.getUuid(), recipient: recipient, group: group};
    var prepared = api_('get', '/api/messages?mine=1').messages.filter(function (message) {
      return message.recipient === recipient && message.status === 'prepared' && message.tracking_enabled
        && isGroupLabel_(message.subject) === !!group;
    }).slice(0, 4);

    var email = CardService.newCardSection()
      .addWidget(paragraph_(group
        ? 'Tracking for <b>' + draft.count + ' recipients</b>: ' + escape_(draft.all.join(', ')) + '.<br>Opens and clicks show for the group, not per person. For per-person tracking, send separate emails.'
        : 'Tracking for <b>' + escape_(recipient) + '</b>.'));
    if (prepared.length) {
      // Continuing is always a visible choice. It is preselected only for a
      // draft started recently, where adding a second item is the likely reason
      // the panel was reopened.
      var resume = Date.now() - prepared[0].created_at < RESUME_WINDOW_MS;
      var target = CardService.newSelectionInput().setType(CardService.SelectionInputType.RADIO_BUTTON)
        .setFieldName('target').setTitle('Which email is this?');
      prepared.forEach(function (message, index) {
        target.addItem('Same email: ' + message.subject + ' (started ' + ago_(message.created_at) + ')', message.id, resume && index === 0);
      });
      target.addItem('A new email', 'new', !resume);
      email.addWidget(target);
    }
    email
      .addWidget(CardService.newTextInput().setFieldName('company').setTitle('Company (optional)'))
      .addWidget(CardService.newTextInput().setFieldName('subject').setTitle('Label (optional)')
        .setHint('For the dashboard. Leave blank to use today’s date.'));

    var link = CardService.newCardSection().setHeader('Tracked link')
      .addWidget(paragraph_('Click in your email where the link should go.'))
      .addWidget(CardService.newTextInput().setFieldName('linkLabel').setTitle('Text people click')
        .setHint('For example: Sponsorship information'))
      .addWidget(CardService.newTextInput().setFieldName('linkUrl').setTitle('Where it goes')
        .setHint('For example: sponsor.frc11096.org'))
      .addWidget(CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX)
        .setFieldName('withPixel').addItem('Also add open tracking (invisible image)', 'yes', false))
      .addWidget(button_('Insert link at cursor', 'insertTrackedLink', params))
      .addWidget(paragraph_('To track links already in your email, save and close the draft, then press <b>Track this draft</b> in the 11096 Outreach side panel.'));
    var pixel = CardService.newCardSection().setHeader('Open tracking only')
      .addWidget(paragraph_('Adds an invisible image at the end of the email. A rough signal: blocked images and privacy proxies affect it.'))
      .addWidget(button_('Insert open tracking', 'insertPixel', params));
    var prefs = CardService.newCardSection().setHeader('More options')
      .setCollapsible(true).setNumUncollapsibleWidgets(0)
      .addWidget(paragraph_('A button that lets the recipient opt out of future outreach. Never added unless you press this.'))
      .addWidget(button_('Insert preferences button at cursor', 'insertOptOut', params));
    var after = CardService.newCardSection().setHeader('After you send')
      .addWidget(paragraph_('Gmail closes this panel after each insert. Reopen it to add another item to the same email. After you press Send, the add-on finds the email in Sent and starts counting on its own.'))
      .addWidget(dashboardButton_());

    var card = CardService.newCardBuilder()
      .setHeader(CardService.newCardHeader().setTitle('Track sponsor email').setSubtitle(group ? draft.count + ' recipients' : recipient))
      .addSection(email).addSection(link).addSection(pixel);
    // The preference page suppresses one address, so it is not offered for group emails.
    if (!group) card.addSection(prefs);
    return card.addSection(after).build();
  } catch (error) { return errorCard_(error); }
}

var RESUME_WINDOW_MS = 2 * 60 * 60 * 1000;

/**
 * Returns the registration for the email this card is tracking, creating it on
 * first use. The server call is idempotent per ID, so it also re-issues the
 * same opaque pixel URL without storing it in properties or card parameters.
 */
function ensureTracking_(e, params) {
  var chosen = input_(e, 'target');
  var continuing = !!chosen && chosen !== 'new';
  var id = continuing ? chosen : params.id;
  var found = lookup_(id);
  var company, subject;
  if (found) {
    if (found.recipient !== params.recipient || found.status !== 'prepared' || !found.tracking_enabled
        || isGroupLabel_(found.subject) !== !!params.group) {
      throw new Error('This tracking record is no longer available for draft insertion. Choose “A new email”.');
    }
    company = found.company; subject = found.subject;
  } else {
    if (continuing) throw new Error('This tracking record is no longer available for draft insertion. Choose “A new email”.');
    var draft = draftRecipients_(e);
    company = input_(e, 'company').trim();
    subject = input_(e, 'subject').trim() || defaultLabel_();
    if (draft.count > 1) {
      // The server suppresses per address and only knows the primary one, so check the rest here.
      var blocked = api_('get', '/api/suppressions').suppressions.map(function (row) { return row.recipient; });
      draft.all.forEach(function (address) {
        if (blocked.indexOf(address) !== -1) throw new Error(address + ' is on the do-not-contact list. Remove them before tracking this email.');
      });
      subject = '[Group of ' + draft.count + '] ' + subject;
    }
  }
  return api_('post', '/api/messages', {id: id, recipient: params.recipient, company: company, subject: subject});
}

function lookup_(id) {
  try { return api_('get', '/api/messages/' + id).message; }
  catch (error) { if (error.status === 404) return null; throw error; }
}

function defaultLabel_() { return 'Email, ' + new Date().toDateString().slice(4, 10).replace(' 0', ' '); }

function ago_(timestamp) {
  var minutes = Math.max(0, Math.floor((Date.now() - timestamp) / 60000));
  if (minutes < 2) return 'just now';
  if (minutes < 60) return minutes + ' min ago';
  if (minutes < 1440) return Math.floor(minutes / 60) + ' h ago';
  return Math.floor(minutes / 1440) + ' d ago';
}

function insertPixel(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params);
    return draftInsert_(ensureTracking_(e, params).pixelHtml, CardService.UpdateDraftBodyType.INSERT_AT_END);
  } catch (error) { return failedInsert_(error); }
}

function insertTrackedLink(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params);
    if (!input_(e, 'linkLabel').trim() || !input_(e, 'linkUrl').trim()) {
      throw new Error('Enter the link text and where it goes, or skip the link.');
    }
    var url = input_(e, 'linkUrl').trim();
    if (!/^[a-z][a-z0-9+.-]*:/i.test(url)) url = 'https://' + url;
    var tracking = ensureTracking_(e, params);
    var result = api_('post', '/api/messages/' + tracking.message.id + '/links', {
      label: input_(e, 'linkLabel'), destination: url
    });
    // The optional pixel rides along with the link, so the common case is one press.
    var html = result.html + (input_(e, 'withPixel') === 'yes' ? tracking.pixelHtml : '');
    return draftInsert_(html, CardService.UpdateDraftBodyType.IN_PLACE_INSERT);
  } catch (error) { return failedInsert_(error); }
}

function insertOptOut(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params);
    if (params.group) throw new Error('The preferences button is for single-recipient emails.');
    return draftInsert_(emailPreferencesButton_(ensureTracking_(e, params).unsubscribeUrl),
      CardService.UpdateDraftBodyType.IN_PLACE_INSERT);
  } catch (error) { return failedInsert_(error); }
}

function markSent(e) { return changeStatus_(e, 'active', 'Marked sent. Opens and clicks count from now.'); }
function markReplied(e) { return changeStatus_(e, 'replied', 'Reply recorded.'); }

function changeStatus_(e, status, text) {
  try {
    api_('patch', '/api/messages/' + parameters_(e).id, {status: status});
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(onHome()))
      .setNotification(CardService.newNotification().setText(text)).build();
  } catch (error) { return notification_(error.message); }
}

function draftRecipients_(e) {
  var gmail = e.gmail || {};
  return recipients_(gmail.toRecipients || [], gmail.ccRecipients || [], gmail.bccRecipients || []);
}

function recipients_(to, cc, bcc) {
  if (!to.length || cc.length || bcc.length) {
    throw new Error('Add at least one To recipient and leave Cc and Bcc empty, then reopen this panel.');
  }
  var seen = {};
  to.forEach(function (raw) {
    var value = String(raw).trim().toLowerCase();
    if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value)) throw new Error('Enter complete email addresses.');
    seen[value] = true;
  });
  var all = Object.keys(seen).sort();
  if (all.length > 10) throw new Error('Tracking supports at most 10 To recipients.');
  return {primary: all[0], all: all, key: all.join(','), count: all.length};
}

function assertRecipient_(e, params) {
  if (draftRecipients_(e).key !== (params.group || params.recipient)) {
    throw new Error('The draft recipients changed. Reopen this panel to track the new recipients.');
  }
}

function isGroupLabel_(subject) { return /^\[Group of \d+\] /.test(String(subject)); }

function api_(method, path, data) {
  var token = ScriptApp.getIdentityToken();
  if (!token) throw new Error('Authorize the add-on with your team Google account first.');
  var options = {
    method: method, contentType: 'application/json', muteHttpExceptions: true,
    followRedirects: false, headers: {Authorization: 'Bearer ' + token}
  };
  if (data !== undefined) options.payload = JSON.stringify(data);
  var response = UrlFetchApp.fetch(baseUrl_() + path, options);
  var code = response.getResponseCode();
  var result;
  try { result = JSON.parse(response.getContentText()); }
  catch (_) { throw new Error('The tracking service returned an invalid response. Check its deployment and Access path rules.'); }
  if (code < 200 || code >= 300) {
    var failure = new Error(result.error || 'The tracking service is unavailable.');
    failure.status = code;
    throw failure;
  }
  return result;
}

function baseUrl_() {
  var value = PropertiesService.getScriptProperties().getProperty('API_BASE_URL') || 'https://outreach.frc11096.org';
  if (value !== 'https://outreach.frc11096.org') throw new Error('API_BASE_URL must match the team tracking origin. Update the source and manifest together to change hosts.');
  return value;
}

function input_(e, field) {
  var inputs = (e.commonEventObject || {}).formInputs || {};
  return inputs[field] && inputs[field].stringInputs ? inputs[field].stringInputs.value[0] || '' : '';
}
function parameters_(e) { return (e.commonEventObject || {}).parameters || e.parameters || {}; }
function escape_(text) {
  return String(text).replace(/[&<>"']/g, function (char) { return {'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'}[char]; });
}
function emailPreferencesButton_(url) {
  return '<br><a href="' + escape_(url) + '" role="button" aria-label="Manage email preferences for Team 11096 sponsor outreach" style="display:inline-block;padding:8px 14px;border:1px solid #63776b;border-radius:5px;background-color:#f4f7f4;color:#294235;font-family:Arial,sans-serif;font-size:12px;line-height:16px;text-decoration:none">Manage email preferences</a><br>';
}
function card_(title, subtitle, section) {
  return CardService.newCardBuilder().setHeader(CardService.newCardHeader().setTitle(title).setSubtitle(subtitle)).addSection(section).build();
}
function dashboardButton_() {
  return CardService.newTextButton().setText('Open dashboard')
    .setOpenLink(CardService.newOpenLink().setUrl(baseUrl_() + '/team/'));
}
function paragraph_(text) { return CardService.newTextParagraph().setText(text); }
function button_(text, callback, params) {
  return CardService.newTextButton().setText(text).setOnClickAction(CardService.newAction().setFunctionName(callback).setParameters(params || {}));
}
function notification_(text) {
  return CardService.newActionResponseBuilder().setNotification(CardService.newNotification().setText(text)).build();
}
function errorCard_(error) { return card_('11096 Outreach', 'Setup or draft needs attention', CardService.newCardSection().addWidget(paragraph_(escape_(error.message)))); }
function draftInsert_(html, type) {
  return CardService.newUpdateDraftActionResponseBuilder().setUpdateDraftBodyAction(
    CardService.newUpdateDraftBodyAction().addUpdateContent(html, CardService.ContentType.MUTABLE_HTML).setUpdateType(type)
  ).build();
}
function failedInsert_(error) {
  // A compose edit callback must return an UpdateDraftActionResponse. An
  // ActionResponse notification is the wrong return type for this Gmail API.
  throw new Error(error.message);
}

/* ---------- Gmail: sending, replies and bounces ---------- */

/** Runs from the hourly trigger. Apps Script stops a run after 6 minutes. */
function syncGmail() { return syncGmail_(Date.now() + 4 * 60 * 1000); }

function checkGmail() {
  try {
    var found = syncGmail_(Date.now() + 20000);
    var parts = [];
    if (found.sent) parts.push(found.sent + ' sent');
    if (found.replied) parts.push(found.replied + ' replied');
    if (found.other) parts.push(found.other + ' other update' + (found.other === 1 ? '' : 's'));
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(onHome()))
      .setNotification(CardService.newNotification().setText(parts.length ? 'Found ' + parts.join(', ') + '.' : 'Nothing new in Gmail.')).build();
  } catch (error) { return notification_(error.message); }
}

/** Keeps one hourly check per person. Returns false where triggers are unavailable. */
function ensureSyncTrigger_() {
  try {
    var exists = ScriptApp.getProjectTriggers().some(function (trigger) { return trigger.getHandlerFunction() === 'syncGmail'; });
    if (!exists) ScriptApp.newTrigger('syncGmail').timeBased().everyHours(1).create();
    return true;
  } catch (error) {
    console.warn('Hourly Gmail check unavailable: ' + error.message);
    return false;
  }
}

/**
 * Finds each tracked email in Sent (by the tracking paths in its body), then
 * reads its thread's headers for replies, automatic replies and bounces.
 * Stops starting new records at the deadline. The rest wait for the next run.
 */
function syncGmail_(deadline) {
  var work = api_('get', '/api/gmail/sync');
  var found = {sent: 0, replied: 0, other: 0};
  for (var i = 0; i < work.records.length && Date.now() < deadline; i++) {
    var record = work.records[i];
    try {
      var report = {};
      if (!record.thread_id) {
        var sent = findSent_(record);
        if (sent) {
          report.sent = sent;
          record.thread_id = sent.thread_id;
          record.sent_at = record.status === 'prepared' || !record.sent_at ? sent.at : Math.min(record.sent_at, sent.at);
          found.sent += record.status === 'prepared' ? 1 : 0;
        }
      }
      if (record.thread_id && record.sent_at) {
        var events = threadEvents_(Gmail.Users.Threads.get('me', record.thread_id, {format: 'metadata', metadataHeaders: REPLY_HEADERS}), record.sent_at, work.domain);
        if (events.length) report.events = events.slice(-20);
      }
      if (report.sent || report.events) {
        var before = record.status;
        var result = api_('post', '/api/messages/' + record.id + '/gmail', report);
        if (result.status === 'replied' && before !== 'replied') found.replied++;
        (report.events || []).forEach(function (event) { if (event.kind !== 'replied') found.other++; });
      }
    } catch (error) {
      // One unreadable thread or rejected report must not stop the others.
      console.warn('Gmail check skipped a record: ' + error.message);
    }
  }
  return found;
}

var REPLY_HEADERS = ['From', 'Subject', 'Auto-Submitted', 'X-Autoreply', 'X-Autorespond', 'Precedence', 'Content-Type', 'X-Failed-Recipients'];

function findSent_(record) {
  var after = Math.floor((record.created_at - 60 * 60 * 1000) / 1000);
  var list = Gmail.Users.Messages.list('me', {q: 'in:sent to:' + record.recipient + ' after:' + after, maxResults: 10});
  var messages = list.messages || [];
  for (var i = 0; i < messages.length; i++) {
    var message = Gmail.Users.Messages.get('me', messages[i].id, {format: 'full'});
    if (containsMarker_(bodyText_(message.payload), record.markers)) {
      return {at: Number(message.internalDate), thread_id: message.threadId};
    }
  }
  return null;
}

function containsMarker_(text, markers) {
  return markers.some(function (marker) { return text.indexOf(marker) !== -1; });
}

/** Text and HTML parts of a Gmail API payload, decoded and joined. */
function bodyText_(part) {
  if (!part) return '';
  var own = '';
  if (/^text\/(html|plain)/i.test(part.mimeType || '') && part.body && part.body.data) {
    own = decodeBytes_(toBytes_(part.body.data), charsetOf_(headerFromList_(part.headers, 'Content-Type')));
  }
  return own + (part.parts || []).map(bodyText_).join('\n');
}

/** Replies, automatic replies and bounces in a thread after the email was sent. */
function threadEvents_(thread, sentAt, domain) {
  var events = [];
  (thread.messages || []).forEach(function (message) {
    var labels = message.labelIds || [];
    var at = Number(message.internalDate);
    if (at <= sentAt || labels.indexOf('SENT') !== -1 || labels.indexOf('DRAFT') !== -1) return;
    var headers = {};
    ((message.payload || {}).headers || []).forEach(function (header) { headers[header.name.toLowerCase()] = header.value; });
    var found = classifyReply_(headers, domain);
    if (found) {
      found.at = at; found.ref = message.id;
      events.push(found);
    }
  });
  return events;
}

/**
 * Tells a real reply from an automatic reply or a bounce using headers only.
 * Returns null for mail from teammates, which is not the sponsor replying.
 */
function classifyReply_(headers, domain) {
  var from = String(headers.from || '');
  var subject = String(headers.subject || '');
  var failed = String(headers['x-failed-recipients'] || '').split(',')[0].trim().toLowerCase();
  if (/mailer-daemon|postmaster/i.test(from) || /multipart\/report/i.test(headers['content-type'] || '') || failed) {
    if (/delay|delayed|retrying|will retry/i.test(subject)) return {kind: 'delayed'};
    var bounce = {kind: 'bounce'};
    if (/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(failed)) bounce.address = failed;
    return bounce;
  }
  var auto = headers['auto-submitted'];
  if ((auto && !/^\s*no\s*$/i.test(auto)) || headers['x-autoreply'] || headers['x-autorespond']
      || /auto[_-]?reply|bulk|junk/i.test(headers.precedence || '')
      || /^\s*(automatic reply|auto[- ]?reply|autoreply|out of (the )?office|ooo\b|away from (the )?office|réponse automatique|respuesta automática|abwesenheitsnotiz)/i.test(subject)) {
    return {kind: 'auto_reply'};
  }
  var address = (from.match(/[^\s<>",;]+@[^\s<>",;]+/) || [''])[0].toLowerCase();
  if (domain && address.slice(-(domain.length + 1)) === '@' + domain.toLowerCase()) return null;
  return {kind: 'replied'};
}

/* ---------- One-press tracking for a whole draft ---------- */

function untrackedDrafts_(limit) {
  var list;
  try { list = Gmail.Users.Drafts.list('me', {maxResults: limit * 2}); }
  catch (error) { console.warn('Drafts unavailable: ' + error.message); return []; }
  var drafts = [];
  (list.drafts || []).forEach(function (item) {
    if (drafts.length >= limit) return;
    var draft = Gmail.Users.Drafts.get('me', item.id, {format: 'metadata', metadataHeaders: ['To', 'Cc', 'Bcc', 'Subject']});
    var headers = (draft.message.payload || {}).headers || [];
    try {
      recipients_(addresses_(headerFromList_(headers, 'To')), addresses_(headerFromList_(headers, 'Cc')), addresses_(headerFromList_(headers, 'Bcc')));
    } catch (_) { return; }
    drafts.push({id: item.id, to: headerFromList_(headers, 'To'), subject: headerFromList_(headers, 'Subject')});
  });
  return drafts;
}

function trackDraft(e) {
  try {
    var result = trackDraft_(parameters_(e).draft);
    var text = 'Tracking added: ' + result.tracked + ' link' + (result.tracked === 1 ? '' : 's') + ' and open tracking.';
    if (result.skipped) text += ' ' + result.skipped + ' link' + (result.skipped === 1 ? ' goes' : 's go') + ' to a site that isn’t approved and ' + (result.skipped === 1 ? 'was' : 'were') + ' left as is.';
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(onHome()))
      .setNotification(CardService.newNotification().setText(text + ' Open the draft and send it.')).build();
  } catch (error) { return notification_(error.message); }
}

function trackDraft_(draftId) {
  var draft = Gmail.Users.Drafts.get('me', draftId, {format: 'raw'});
  var mime = bytesToLatin1_(toBytes_(draft.message.raw));
  var head = splitEntity_(mime).head;
  var people = recipients_(addresses_(mimeHeader_(head, 'To')), addresses_(mimeHeader_(head, 'Cc')), addresses_(mimeHeader_(head, 'Bcc')));
  var html = null;
  mapHtmlParts_(mime, function (value) { if (html === null) html = value; return value; });
  if (html === null) throw new Error('This draft is plain text. Turn on rich text formatting in Gmail, then try again.');
  var origin = api_('get', '/api/me').trackingOrigin;
  if (html.indexOf(origin + '/i/') !== -1 || html.indexOf(origin + '/l/') !== -1) throw new Error('This draft already has tracking.');

  var subject = decodeHeaderWords_(mimeHeader_(head, 'Subject')).trim().slice(0, 150) || defaultLabel_();
  if (people.count > 1) {
    var blocked = api_('get', '/api/suppressions').suppressions.map(function (row) { return row.recipient; });
    people.all.forEach(function (address) {
      if (blocked.indexOf(address) !== -1) throw new Error(address + ' is on the do-not-contact list. Remove them before tracking this email.');
    });
    subject = '[Group of ' + people.count + '] ' + subject;
  }
  var tracking = api_('post', '/api/messages', {id: Utilities.getUuid(), recipient: people.primary, company: '', subject: subject});
  var counts = {tracked: 0, skipped: 0};
  var updated = mapHtmlParts_(mime, function (value) {
    var result = trackLinks_(value, origin, function (label, url) {
      try { return api_('post', '/api/messages/' + tracking.message.id + '/links', {label: label, destination: url}).trackedUrl; }
      catch (error) { if (error.status === 400) return null; throw error; }
    });
    counts.tracked += result.tracked; counts.skipped += result.skipped;
    return addPixel_(result.html, tracking.pixelHtml);
  });
  var message = {raw: Utilities.base64EncodeWebSafe(latin1ToBytes_(updated))};
  if (draft.message.threadId) message.threadId = draft.message.threadId;
  Gmail.Users.Drafts.update({id: draftId, message: message}, 'me', draftId);
  return counts;
}

/**
 * Points every web link at a tracked link. The visible text and every other
 * attribute stay as they are. Links the service refuses (a site that is not
 * approved) are left alone and counted as skipped.
 */
function trackLinks_(html, trackingOrigin, makeLink) {
  var tracked = 0, skipped = 0;
  var out = html.replace(/<a\b([^>]*?)\bhref\s*=\s*(["'])([\s\S]*?)\2([^>]*)>([\s\S]*?)<\/a>/gi, function (whole, before, quote, href, after, inner) {
    var url = decodeEntities_(href).trim();
    if (!/^https?:\/\//i.test(url) || url.indexOf(trackingOrigin) === 0) return whole;
    url = url.replace(/^http:/i, 'https:');
    var label = decodeEntities_(inner.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();
    // The label is only for the dashboard. A label that is a URL would have to
    // match the destination exactly, so name the site instead.
    if (!label || /^(https?:\/\/|www\.)/i.test(label)) label = 'Link to ' + url.replace(/^https:\/\//i, '').split(/[\/?#]/)[0];
    var trackedUrl = makeLink(label.slice(0, 200), url);
    if (!trackedUrl) { skipped++; return whole; }
    tracked++;
    return '<a' + before + 'href=' + quote + escape_(trackedUrl) + quote + after + '>' + inner + '</a>';
  });
  return {html: out, tracked: tracked, skipped: skipped};
}

function addPixel_(html, pixel) {
  var end = html.search(/<\/body>/i);
  return end === -1 ? html + pixel : html.slice(0, end) + pixel + html.slice(end);
}

/* ---------- MIME helpers (draft edits keep everything but the HTML part) ---------- */

function splitEntity_(entity) {
  var match = /\r?\n\r?\n/.exec(entity);
  if (!match) return {head: entity, sep: '', body: ''};
  return {head: entity.slice(0, match.index), sep: match[0], body: entity.slice(match.index + match[0].length)};
}

function mimeHeader_(head, name) {
  var unfolded = head.replace(/\r?\n[ \t]+/g, ' ');
  var match = new RegExp('^' + name + ':[ \\t]*(.*)$', 'im').exec(unfolded);
  return match ? match[1].trim() : '';
}

function headerFromList_(headers, name) {
  var found = (headers || []).filter(function (header) { return header.name.toLowerCase() === name.toLowerCase(); })[0];
  return found ? found.value : '';
}

function charsetOf_(contentType) {
  var match = /charset\s*=\s*"?([^";\s]+)/i.exec(contentType || '');
  return match ? match[1] : 'UTF-8';
}

/**
 * Rewrites every text/html part of a MIME entity (a latin1 string, one
 * character per byte) with fn, re-encoding it as UTF-8 base64. Everything else
 * is returned byte for byte.
 */
function mapHtmlParts_(entity, fn) {
  var parts = splitEntity_(entity);
  var type = mimeHeader_(parts.head, 'Content-Type') || 'text/plain';
  var newline = parts.head.indexOf('\r\n') !== -1 ? '\r\n' : '\n';
  if (/^multipart\//i.test(type)) {
    var boundary = (/boundary\s*=\s*"?([^";]+)"?/i.exec(type) || [])[1];
    if (!boundary) return entity;
    var pieces = parts.body.split('--' + boundary);
    for (var i = 1; i < pieces.length; i++) {
      if (/^--/.test(pieces[i])) break;
      var lead = /^[ \t]*\r?\n/.exec(pieces[i]);
      var trail = /\r?\n$/.exec(pieces[i]);
      if (!lead) continue;
      var start = lead[0].length;
      var end = trail ? pieces[i].length - trail[0].length : pieces[i].length;
      pieces[i] = pieces[i].slice(0, start) + mapHtmlParts_(pieces[i].slice(start, end), fn) + pieces[i].slice(end);
    }
    return parts.head + parts.sep + pieces.join('--' + boundary);
  }
  if (!/^text\/html/i.test(type)) return entity;
  var encoding = (mimeHeader_(parts.head, 'Content-Transfer-Encoding') || '7bit').toLowerCase();
  var raw = encoding === 'base64' ? bytesToLatin1_(Utilities.base64Decode(parts.body.replace(/\s+/g, '')))
    : encoding === 'quoted-printable' ? parts.body.replace(/=\r?\n/g, '').replace(/=([0-9A-F]{2})/gi, function (_, hex) { return String.fromCharCode(parseInt(hex, 16)); })
    : parts.body;
  var html = decodeBytes_(latin1ToBytes_(raw), charsetOf_(type));
  var changed = fn(html);
  if (changed === html) return entity;
  var encoded = Utilities.base64Encode(changed, Utilities.Charset.UTF_8).replace(/.{76}(?=.)/g, '$&' + newline);
  var head = setMimeHeader_(parts.head, 'Content-Type', /charset\s*=/i.test(type) ? type.replace(/charset\s*=\s*"?[^";\s]+"?/i, 'charset="UTF-8"') : type + '; charset="UTF-8"', newline);
  head = setMimeHeader_(head, 'Content-Transfer-Encoding', 'base64', newline);
  return head + parts.sep + encoded + newline;
}

function setMimeHeader_(head, name, value, newline) {
  var pattern = new RegExp('^' + name + ':[^\\r\\n]*(\\r?\\n[ \\t][^\\r\\n]*)*', 'im');
  return pattern.test(head) ? head.replace(pattern, name + ': ' + value) : head + newline + name + ': ' + value;
}

/** Decodes RFC 2047 encoded words in a header such as Subject. */
function decodeHeaderWords_(value) {
  return String(value).replace(/=\?([^?]+)\?([BQ])\?([^?]*)\?=\s*/gi, function (_, charset, kind, text) {
    var bytes = kind.toUpperCase() === 'B' ? Utilities.base64Decode(text)
      : latin1ToBytes_(text.replace(/_/g, ' ').replace(/=([0-9A-F]{2})/gi, function (__, hex) { return String.fromCharCode(parseInt(hex, 16)); }));
    return decodeBytes_(bytes, charset);
  });
}

function addresses_(value) { return (String(value || '').match(/[^\s<>",;]+@[^\s<>",;]+/g) || []); }

function decodeEntities_(text) {
  return String(text).replace(/&(#x[0-9a-f]+|#\d+|amp|lt|gt|quot|apos|#39|nbsp);/gi, function (whole, name) {
    var lower = name.toLowerCase();
    if (lower[0] === '#') return String.fromCharCode(lower[1] === 'x' ? parseInt(lower.slice(2), 16) : parseInt(lower.slice(1), 10));
    return {amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' '}[lower];
  });
}

/** Gmail's advanced service may hand back bytes or a web-safe base64 string. */
function toBytes_(data) { return typeof data === 'string' ? Utilities.base64DecodeWebSafe(data) : data; }
function decodeBytes_(bytes, charset) { return Utilities.newBlob(bytes).getDataAsString(charset || 'UTF-8'); }
function bytesToLatin1_(bytes) {
  var out = [];
  for (var i = 0; i < bytes.length; i += 8192) {
    out.push(String.fromCharCode.apply(null, Array.prototype.slice.call(bytes, i, i + 8192).map(function (b) { return b & 255; })));
  }
  return out.join('');
}
function latin1ToBytes_(text) {
  var bytes = new Array(text.length);
  for (var i = 0; i < text.length; i++) { var code = text.charCodeAt(i) & 255; bytes[i] = code > 127 ? code - 256 : code; }
  return bytes;
}
