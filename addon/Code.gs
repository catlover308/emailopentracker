/** Native Gmail compose add-on. It never reads message bodies or sends mail. */
function onHome() {
  try {
    var messages = api_('get', '/api/messages?mine=1').messages;
    var waiting = messages.filter(function (message) { return message.status === 'prepared' && message.tracking_enabled; }).slice(0, 6);
    var recent = messages.filter(function (message) { return message.status === 'active' || message.status === 'replied'; }).slice(0, 8);
    var builder = CardService.newCardBuilder()
      .setHeader(CardService.newCardHeader().setTitle('11096 Outreach').setSubtitle('Sponsor conversations, in Gmail'));
    if (waiting.length) {
      // The step people forget: nothing counts until the email is marked sent.
      var todo = CardService.newCardSection().setHeader('Sent these? Mark them')
        .addWidget(paragraph_('Opens and clicks only count after you mark an email sent.'));
      waiting.forEach(function (message) {
        todo.addWidget(CardService.newDecoratedText()
          .setTopLabel(escape_(message.company || message.recipient))
          .setText(escape_(message.subject)).setWrapText(true)
          .setBottomLabel(escape_('Prepared ' + ago_(message.created_at) + (message.previews ? ' · ' + message.previews + ' request(s) already, not counted' : '')))
          .setButton(button_('Mark sent', 'markSent', {id: message.id})));
      });
      builder.addSection(todo);
    }
    var section = CardService.newCardSection().setHeader('Recent');
    if (!recent.length) {
      section.addWidget(paragraph_(waiting.length ? 'No sent emails yet.' : 'To track an email, open a draft and choose <b>Track sponsor email</b> from the compose add-ons menu.'));
    }
    recent.forEach(function (message) {
      var text = CardService.newDecoratedText()
        .setTopLabel(escape_(message.company || message.recipient))
        .setText(escape_(message.subject)).setWrapText(true)
        .setBottomLabel(escape_((message.status === 'replied' ? 'Replied' : 'Sent') + ' · ' + message.opens + ' open signals · ' + message.clicks + ' link signals'));
      if (message.status === 'active') text.setButton(button_('Got a reply', 'markReplied', {id: message.id}));
      section.addWidget(text);
    });
    section.addWidget(dashboardButton_());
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
      .addWidget(paragraph_('Links already in your email are not tracked. To track one, delete it and insert it here.'));
    var pixel = CardService.newCardSection().setHeader('Open tracking only')
      .addWidget(paragraph_('Adds an invisible image at the end of the email. A rough signal: blocked images and privacy proxies affect it.'))
      .addWidget(button_('Insert open tracking', 'insertPixel', params));
    var prefs = CardService.newCardSection().setHeader('More options')
      .setCollapsible(true).setNumUncollapsibleWidgets(0)
      .addWidget(paragraph_('A button that lets the recipient opt out of future outreach. Never added unless you press this.'))
      .addWidget(button_('Insert preferences button at cursor', 'insertOptOut', params));
    var after = CardService.newCardSection().setHeader('After you send')
      .addWidget(paragraph_('Gmail closes this panel after each insert. Reopen it to add another item to the same email. Once you press Send, open 11096 Outreach in the Gmail side panel and choose <b>Mark sent</b>. Nothing counts until you do.'))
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
  var to = gmail.toRecipients || [];
  var cc = gmail.ccRecipients || [];
  var bcc = gmail.bccRecipients || [];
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
