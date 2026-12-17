import test from 'node:test';
import assert from 'node:assert/strict';
import { resetBody, verificationBody } from '../mail.mjs';

const BRAND = ['#eef4fa', '#ffffff', '#d8e4ef', '#0682c5', '#11192c', '#5b6b80'];
// The warm paper palette the product shipped with before the CloudBills rebrand.
const RETIRED = ['#f6f5f1', '#ddd8cc', '#8a6d3b', '#1c1b18', '#5a564c', '#eee9dd', '#8b8779'];

for (const [name, build] of [['reset', resetBody], ['verification', verificationBody]]) {
  const { html, text } = build({ link: 'https://cloudbills.in/x', account: 'a@cloudbills.in', expiresMinutes: 60 });

  test(`the ${name} email is sent in the CloudBills palette`, () => {
    for (const hex of BRAND) assert.ok(html.includes(hex), `${name} missing ${hex}`);
    for (const hex of RETIRED) assert.ok(!html.includes(hex), `${name} still uses retired ${hex}`);
  });

  test(`the ${name} email signs itself as CloudBills`, () => {
    assert.match(html, /CloudBills/);
    assert.match(text, /CloudBills/);
    assert.doesNotMatch(`${html}${text}`, /Nexora/i);
  });

  test(`the ${name} email shows the CloudBills logo, not just the word`, () => {
    assert.match(html, /<img src="https:\/\/cloudbills\.in\/brand\/cloudbills-logo\.png"/);
  });
}
