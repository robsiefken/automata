'use strict';

// Email files (.eml). Read headers and body with mailparser. Write a reply
// draft as a new .eml with a small RFC 5322 builder.

const { simpleParser } = require('mailparser');

function headerText(value) {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value.text === 'string') return value.text;
  return '';
}

function htmlToText(html) {
  return String(html || '')
    .replace(/<\s*(script|style)[^>]*>[\s\S]*?<\s*\/\s*\1\s*>/gi, ' ')
    .replace(/<\s*br\s*\/?\s*>/gi, '\n')
    .replace(/<\s*\/\s*(p|div|li|tr|h[1-6])\s*>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .replace(/[ \t]{2,}/g, ' ')
    .trim();
}

function referencesList(value) {
  if (!value) return [];
  if (Array.isArray(value)) return value.map(String).filter(Boolean);
  return String(value).split(/\s+/).filter(Boolean);
}

/** Parse an .eml buffer. Returns headers, plain text body and a display text. */
async function parseEmlBuffer(buffer) {
  const parsed = await simpleParser(buffer);
  const headers = {
    from: headerText(parsed.from),
    to: headerText(parsed.to),
    cc: headerText(parsed.cc),
    subject: headerText(parsed.subject),
    date: parsed.date instanceof Date && !Number.isNaN(parsed.date.getTime()) ? parsed.date.toISOString() : '',
    messageId: headerText(parsed.messageId),
    inReplyTo: headerText(parsed.inReplyTo),
    references: referencesList(parsed.references),
  };

  let body = '';
  if (typeof parsed.text === 'string' && parsed.text.trim()) {
    body = parsed.text.replace(/\r\n/g, '\n').trim();
  } else if (parsed.html) {
    body = htmlToText(parsed.html);
  }

  const text = formatEmlForDisplay(headers, body);
  return { headers, body, text };
}

function formatEmlForDisplay(headers, body) {
  const lines = [];
  if (headers.from) lines.push(`From: ${headers.from}`);
  if (headers.to) lines.push(`To: ${headers.to}`);
  if (headers.cc) lines.push(`Cc: ${headers.cc}`);
  lines.push(`Subject: ${headers.subject || '(no subject)'}`);
  if (headers.date) lines.push(`Date: ${headers.date}`);
  lines.push('', body || '(no text in this message)');
  return lines.join('\n');
}

function encodeHeaderValue(value) {
  const clean = String(value == null ? '' : value).replace(/[\r\n]+/g, ' ').trim();
  if (/^[\x20-\x7E]*$/.test(clean)) return clean;
  return `=?UTF-8?B?${Buffer.from(clean, 'utf8').toString('base64')}?=`;
}

function wrapBase64(text, width = 76) {
  const encoded = Buffer.from(text, 'utf8').toString('base64');
  const lines = [];
  for (let i = 0; i < encoded.length; i += width) lines.push(encoded.slice(i, i + width));
  return lines.join('\r\n');
}

function quoteBody(body) {
  return String(body || '')
    .replace(/\r\n/g, '\n')
    .split('\n')
    .map((line) => `> ${line}`)
    .join('\n');
}

/**
 * Build a reply draft as an .eml string.
 * original: { headers: { from, to, subject, date, messageId, references }, body }
 */
function buildReplyEml({ original, replyText, now = new Date() }) {
  const headers = (original && original.headers) || {};
  const body = (original && original.body) || '';
  const reply = String(replyText || '').replace(/\r\n/g, '\n').trim();

  const subject = headers.subject || '(no subject)';
  const replySubject = /^\s*re\s*:/i.test(subject) ? subject : `Re: ${subject}`;

  const from = headers.to || '';
  const to = headers.from || '';

  const refs = referencesList(headers.references);
  if (headers.messageId && !refs.includes(headers.messageId)) refs.push(headers.messageId);

  const out = [];
  if (from) out.push(`From: ${encodeHeaderValue(from)}`);
  if (to) out.push(`To: ${encodeHeaderValue(to)}`);
  out.push(`Subject: ${encodeHeaderValue(replySubject)}`);
  out.push(`Date: ${now.toUTCString().replace('GMT', '+0000')}`);
  if (headers.messageId) out.push(`In-Reply-To: ${encodeHeaderValue(headers.messageId)}`);
  if (refs.length > 0) out.push(`References: ${encodeHeaderValue(refs.join(' '))}`);
  out.push('MIME-Version: 1.0');
  out.push('Content-Type: text/plain; charset=utf-8');
  out.push('Content-Transfer-Encoding: base64');
  out.push('');

  const quoted = [];
  quoted.push('----- Original message -----');
  if (headers.from) quoted.push(`From: ${headers.from}`);
  if (headers.date) quoted.push(`Date: ${headers.date}`);
  quoted.push(`Subject: ${subject}`);
  quoted.push('');
  quoted.push(quoteBody(body));

  const fullText = `${reply}\n\n${quoted.join('\n')}\n`;
  out.push(wrapBase64(fullText));
  out.push('');
  return out.join('\r\n');
}

module.exports = { parseEmlBuffer, formatEmlForDisplay, buildReplyEml, encodeHeaderValue };
