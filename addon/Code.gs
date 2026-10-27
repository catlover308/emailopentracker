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
      .addWidget(paragraph_('You choose when to insert the pixel and tracked links. Send with Gmail’s normal Send button. Then activate tracking from this add-on’s home screen.'));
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
  var section = CardService.newCardSection()
    .addWidget(paragraph_('<b>' + escape_(message.subject) + '</b><br>' + escape_(message.recipient)))
    .addWidget(CardService.newTextInput().setFieldName('linkLabel').setTitle('Link text').setValue('Sponsorship information'))
    .addWidget(CardService.newTextInput().setFieldName('linkUrl').setTitle('Destination URL').setValue('https://sponsor.frc11096.org/'))
    .addWidget(paragraph_('Use a team website or sponsor-packet link. Other destination hosts need maintainer approval.'))
    .addWidget(CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX)
      .setFieldName('includePixel').addItem('Include open-tracking pixel', 'yes', false))
    .addWidget(CardService.newSelectionInput().setType(CardService.SelectionInputType.CHECK_BOX)
      .setFieldName('includeOptOut').addItem('Include email-preferences link', 'yes', true))
    .addWidget(button_('Append tracking block', 'insertTrackedBlock', params))
    .addWidget(paragraph_('Link tracking is the default. Add the optional pixel for approximate open signals; blocked images and privacy proxies affect accuracy. Inbox placement is never guaranteed.'))
    .addWidget(paragraph_('Append once per draft. Gmail closes this popup afterward. The add-on cannot inspect your draft body to detect duplicate insertions. Draft previews are excluded from counts until you activate tracking.'))
    .addWidget(button_('Insert tracked link at cursor', 'insertTrackedLink', params))
    .addWidget(button_('Insert open-tracking pixel only', 'insertPixel', params))
    .addWidget(button_('Insert opt-out link at cursor', 'insertOptOut', params))
    .addWidget(paragraph_('Existing links are unchanged. To track one, replace it using the button above. Do not change the recipient or reuse this tracking in another email.'))
    .addWidget(paragraph_('After sending, open the add-on home screen and choose “I sent this in Gmail.” Gmail does not notify this add-on when Send is pressed.'));
  return card_('Tracking prepared', 'Send normally through Google Workspace', section);
}

function insertTrackedBlock(e) {
  try {
    var params = parameters_(e);
    assertRecipient_(e, params.recipient);
    var detail = api_('get', '/api/messages/' + params.id);
    var result = api_('post', '/api/messages', {
      id: params.id, recipient: params.recipient,
      company: detail.message.company, subject: detail.message.subject
    });
    var link = api_('post', '/api/messages/' + params.id + '/links', {
      label: input_(e, 'linkLabel'), destination: input_(e, 'linkUrl')
    });
    var html = '<br>' + link.html;
    if (input_(e, 'includePixel') === 'yes') html += result.pixelHtml;
    if (input_(e, 'includeOptOut') === 'yes') {
      html += '<br><small><a href="' + escape_(result.unsubscribeUrl) + '">Email preferences</a></small><br>';
    }
    return draftInsert_(html, CardService.UpdateDraftBodyType.INSERT_AT_END);
  } catch (error) { return failedInsert_(error); }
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
    return draftInsert_('<a href="' + escape_(result.unsubscribeUrl) + '">Email preferences</a>',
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
