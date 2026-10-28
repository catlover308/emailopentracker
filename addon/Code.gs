/** Native Gmail compose add-on. It never reads message bodies or sends mail. */
function onHome() {
  try {
    var response = api_('get', '/api/messages?mine=1');
    var section = CardService.newCardSection()
      .addWidget(paragraph_('Compose in Gmail, then choose <b>Track sponsor email</b> from the compose add-ons menu.'));
    var messages = response.messages.slice(0, 8);
    if (!messages.length) section.addWidget(paragraph_('No tracked messages yet.'));
    messages.forEach(function (message) {
      section.addWidget(CardService.newDecoratedText()
        .setTopLabel(escape_(message.company || message.recipient))
        .setText(escape_(message.subject)).setWrapText(true)
        .setBottomLabel(escape_(message.status + ' · ' + message.opens + ' open signals · ' + message.clicks + ' click signals')));
      if (message.status === 'prepared') {
        section.addWidget(button_('I sent this in Gmail — activate tracking', 'markSent', {id: message.id}));
      }
      if (message.status === 'active') {
        section.addWidget(button_('Record a reply', 'markReplied', {id: message.id}));
      }
    });
    section.addWidget(CardService.newTextButton().setText('Open team overview')
      .setOpenLink(CardService.newOpenLink().setUrl(baseUrl_())));
    return card_('11096 Outreach', 'Sponsor conversations, in Gmail', section);
  } catch (error) { return errorCard_(error); }
}

function onCompose(e) {
  try {
    var recipient = singleRecipient_(e);
    // Every compose card gets a separate ID. Never use one global "current draft"
    // property: two compose windows would attach tracking to the wrong person.
    var id = Utilities.getUuid();
    var section = CardService.newCardSection()
      .addWidget(paragraph_('Tracking for <b>' + escape_(recipient) + '</b>. Use one recipient per tracked email.'));
    var prepared = api_('get', '/api/messages?mine=1').messages.filter(function (message) {
      return message.recipient === recipient && message.status === 'prepared' && message.tracking_enabled;
    }).slice(0, 5);
    if (prepared.length) {
      section.addWidget(paragraph_('Gmail closes this popup after inserting content. To add another link to the same draft, explicitly continue its prepared tracking below. Check the message label before choosing.'));
      prepared.forEach(function (message) {
        section.addWidget(button_('Continue: ' + message.subject, 'resumeTracking', {id: message.id, recipient: recipient}));
      });
      section.addWidget(paragraph_('For a different email, prepare separate tracking:'));
    }
    section
      .addWidget(CardService.newTextInput().setFieldName('company').setTitle('Company (optional)'))
      .addWidget(CardService.newTextInput().setFieldName('subject').setTitle('Message label')
        .setHint('For your records; this does not change the Gmail subject.'))
      .addWidget(button_('Prepare tracking', 'prepareTracking', {id: id, recipient: recipient}))
      .addWidget(paragraph_('Next screen: choose what to add (link, open pixel, preferences button). Everything is optional.'));
    return card_('Track sponsor email', recipient, section);
  } catch (error) { return errorCard_(error); }
}

function resumeTracking(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params.recipient);
    var result = api_('get', '/api/messages/' + params.id);
    if (result.message.recipient !== params.recipient || result.message.status !== 'prepared' || !result.message.tracking_enabled) {
      throw new Error('This tracking record is no longer available for draft insertion.');
    }
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().pushCard(trackingCard_(result))).build();
  } catch (error) { return notification_(error.message); }
}

function prepareTracking(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params.recipient);
    var label = input_(e, 'subject').trim();
    if (!label) throw new Error('Enter a message label for your records.');
    var result = api_('post', '/api/messages', {
      id: params.id, recipient: params.recipient, company: input_(e, 'company'), subject: label
    });
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().pushCard(trackingCard_(result)))
      .build();
  } catch (error) { return notification_(error.message); }
}

function trackingCard_(result) {
  var message = result.message;
  var params = {id: message.id, recipient: message.recipient};
  var intro = CardService.newCardSection()
    .addWidget(paragraph_('<b>' + escape_(message.subject) + '</b><br>' + escape_(message.recipient)))
    .addWidget(paragraph_('Click in your email where you want something, then press its button. Each button adds <b>one</b> item and every item is optional. Gmail closes this panel after each insert; reopen it from the compose add-ons menu and choose Continue.'));
  var link = CardService.newCardSection().setHeader('1 · Tracked link (optional)')
    .addWidget(paragraph_('Counts clicks. Skip this if your email has no link.'))
    .addWidget(CardService.newTextInput().setFieldName('linkLabel').setTitle('Text people click')
      .setHint('For example: Sponsorship information'))
    .addWidget(CardService.newTextInput().setFieldName('linkUrl').setTitle('Where it goes')
      .setHint('Team site or sponsor packet, e.g. https://sponsor.frc11096.org/. Other hosts need maintainer approval.'))
    .addWidget(button_('Insert link at cursor', 'insertTrackedLink', params))
    .addWidget(paragraph_('Links already in your email are not tracked. To track one, delete it and insert it here.'));
  var pixel = CardService.newCardSection().setHeader('2 · Open tracking (optional)')
    .addWidget(paragraph_('Adds an invisible image at the end of the email. Only a rough signal: blocked images and privacy proxies affect it.'))
    .addWidget(button_('Insert open-tracking pixel', 'insertPixel', params));
  var prefs = CardService.newCardSection().setHeader('3 · Email-preferences button (optional)')
    .addWidget(paragraph_('Lets the recipient opt out of future outreach.'))
    .addWidget(button_('Insert preferences button at cursor', 'insertOptOut', params));
  var after = CardService.newCardSection().setHeader('Then')
    .addWidget(paragraph_('Send with Gmail’s normal Send button, then open this add-on’s home screen and choose “I sent this in Gmail.” Gmail does not tell the add-on when you send, and nothing counts until you do. Insert each item once; the add-on cannot see your draft to catch duplicates. Do not reuse this tracking in another email or change the recipient.'));
  return CardService.newCardBuilder()
    .setHeader(CardService.newCardHeader().setTitle('Add tracking').setSubtitle(message.recipient))
    .addSection(intro).addSection(link).addSection(pixel).addSection(prefs).addSection(after).build();
}

function insertPixel(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params.recipient);
    var detail = api_('get', '/api/messages/' + params.id);
    // Idempotent registration retrieves the same opaque pixel URL without storing
    // that URL in user/script properties or a card's action parameters.
    var result = api_('post', '/api/messages', {
      id: params.id, recipient: params.recipient,
      company: detail.message.company, subject: detail.message.subject
    });
    return draftInsert_(result.pixelHtml, CardService.UpdateDraftBodyType.INSERT_AT_END);
  } catch (error) { return failedInsert_(error); }
}

function insertTrackedLink(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params.recipient);
    if (!input_(e, 'linkLabel').trim() || !input_(e, 'linkUrl').trim()) {
      throw new Error('Enter the link text and where it goes, or skip the link.');
    }
    var result = api_('post', '/api/messages/' + params.id + '/links', {
      label: input_(e, 'linkLabel'), destination: input_(e, 'linkUrl')
    });
    return draftInsert_(result.html, CardService.UpdateDraftBodyType.IN_PLACE_INSERT);
  } catch (error) { return failedInsert_(error); }
}

function insertOptOut(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params.recipient);
    var detail = api_('get', '/api/messages/' + params.id);
    var result = api_('post', '/api/messages', {
      id: params.id, recipient: params.recipient,
      company: detail.message.company, subject: detail.message.subject
    });
    return draftInsert_(emailPreferencesButton_(result.unsubscribeUrl),
      CardService.UpdateDraftBodyType.IN_PLACE_INSERT);
  } catch (error) { return failedInsert_(error); }
}

function markSent(e) { return changeStatus_(e, 'active', 'Tracking activated. Sent status is recorded by you, not verified by Gmail.'); }
function markReplied(e) { return changeStatus_(e, 'replied', 'Reply recorded.'); }

function changeStatus_(e, status, text) {
  try {
    api_('patch', '/api/messages/' + parameters_(e).id, {status: status});
    return CardService.newActionResponseBuilder()
      .setNavigation(CardService.newNavigation().updateCard(onHome()))
      .setNotification(CardService.newNotification().setText(text)).build();
  } catch (error) { return notification_(error.message); }
}

function singleRecipient_(e) {
  var gmail = e.gmail || {};
  var to = gmail.toRecipients || [];
  var cc = gmail.ccRecipients || [];
  var bcc = gmail.bccRecipients || [];
  if (to.length !== 1 || cc.length || bcc.length) {
    throw new Error('Set exactly one To recipient and leave Cc/Bcc empty before preparing tracking.');
  }
  var value = String(to[0]).trim().toLowerCase();
  if (!/^[^\s<>@,;]+@[^\s<>@,;]+\.[^\s<>@,;]+$/.test(value)) throw new Error('Enter one complete email address.');
  return value;
}

function assertRecipient_(e, expected) {
  if (singleRecipient_(e) !== expected) throw new Error('The draft recipient changed. Reopen the compose add-on to prepare separate tracking.');
}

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
  if (code < 200 || code >= 300) throw new Error(result.error || 'The tracking service is unavailable.');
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
