// Which SMTP server delivers the reset and verification mail is deployment detail, not
// source code: the Oracle box relayed through Gmail, the production box relays through
// its own Poste server. These cases pin the resolution rules, including the TLS choice
// that follows the port.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mailReady, smtpConfig } from '../mail.mjs';

const KEYS = ['NEXORA_SMTP_HOST', 'NEXORA_SMTP_PORT', 'NEXORA_SMTP_USER', 'NEXORA_SMTP_PASS', 'NEXORA_SMTP_SERVERNAME'];

function withEnv(values, run) {
  const saved = Object.fromEntries(KEYS.map((key) => [key, process.env[key]]));
  for (const key of KEYS) delete process.env[key];
  Object.assign(process.env, values);
  try {
    return run();
  } finally {
    for (const key of KEYS) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

test('with no mail environment the Gmail relay stands and mail reports itself unready', () => {
  withEnv({}, () => {
    assert.deepEqual(smtpConfig(), {
      host: 'smtp.gmail.com',
      port: 465,
      secure: true,
      user: 'skmurthy1@gmail.com',
      servername: null,
    });
    assert.equal(mailReady(), false, 'a username without a password must not claim mail is configured');
  });
});

test('a local Poste relay on the submission port uses STARTTLS', () => {
  withEnv(
    {
      NEXORA_SMTP_HOST: 'host.docker.internal',
      NEXORA_SMTP_PORT: '587',
      NEXORA_SMTP_USER: 'noreply@cloudbills.in',
      NEXORA_SMTP_PASS: 'a-password',
    },
    () => {
      assert.deepEqual(smtpConfig(), {
        host: 'host.docker.internal',
        port: 587,
        secure: false,
        user: 'noreply@cloudbills.in',
        servername: null,
      });
      assert.equal(mailReady(), true);
    },
  );
});

test('an explicit implicit-TLS port on any host stays secure', () => {
  withEnv({ NEXORA_SMTP_HOST: 'mail.cloudbills.in', NEXORA_SMTP_PORT: '465' }, () => {
    assert.equal(smtpConfig().secure, true);
    assert.equal(smtpConfig().host, 'mail.cloudbills.in');
  });
});

test('a junk port falls back to the default instead of producing NaN', () => {
  withEnv({ NEXORA_SMTP_PORT: 'not-a-number' }, () => {
    assert.equal(smtpConfig().port, 465);
  });
});

// The relay is reached over the docker gateway, so the name on Poste's certificate is
// not the name we connect to. Without an explicit SNI the TLS check fails and the
// credentials never leave the box.
test('an explicit TLS server name rides along with the local relay host', () => {
  withEnv(
    { NEXORA_SMTP_HOST: 'host.docker.internal', NEXORA_SMTP_PORT: '587', NEXORA_SMTP_SERVERNAME: 'mail.cloudbills.in' },
    () => {
      assert.deepEqual(smtpConfig(), {
        host: 'host.docker.internal',
        port: 587,
        secure: false,
        user: 'skmurthy1@gmail.com',
        servername: 'mail.cloudbills.in',
      });
    },
  );
});

test('an empty server name stays unset so the host is verified as-is', () => {
  withEnv({ NEXORA_SMTP_HOST: 'smtp.gmail.com', NEXORA_SMTP_SERVERNAME: '   ' }, () => {
    assert.equal(smtpConfig().servername, null);
  });
});
