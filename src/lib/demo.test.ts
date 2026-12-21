import { afterEach, describe, expect, it } from 'vitest';
import { applyRemoteConfig, razorpayKeyId, resetDemoModeForTests } from './demo';

describe('remote config parsing', () => {
  afterEach(() => resetDemoModeForTests());

  it('reads the razorpay key id only from an enabled config', () => {
    applyRemoteConfig({ demoMode: false, razorpay: { enabled: true, keyId: 'rzp_live_abc' } });
    expect(razorpayKeyId()).toBe('rzp_live_abc');
  });

  it('stays disabled when the deployment has no gateway or the answer is malformed', () => {
    applyRemoteConfig({ razorpay: { enabled: false, keyId: 'rzp_live_abc' } });
    expect(razorpayKeyId()).toBeNull();
    applyRemoteConfig({ razorpay: { enabled: true } });
    expect(razorpayKeyId()).toBeNull();
    applyRemoteConfig(null);
    expect(razorpayKeyId()).toBeNull();
    applyRemoteConfig({ razorpay: { enabled: true, keyId: 42 } });
    expect(razorpayKeyId()).toBeNull();
  });
});
