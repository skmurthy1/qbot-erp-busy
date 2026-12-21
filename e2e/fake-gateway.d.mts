export declare const GATEWAY_SECRET: string;
export declare const GATEWAY_KEY_ID: string;
export declare const FAKE_CHECKOUT_JS: string;

export declare function stubRazorpayGateway(): (
  url: string,
  init?: { method?: string; body?: string },
) => Promise<{ ok: boolean; status: number; json: () => Promise<unknown> }>;
