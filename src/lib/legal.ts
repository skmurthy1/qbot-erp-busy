/**
 * The commercial facts every legal surface shares: the published business identity
 * and the two documents a payment-gateway review looks for in the footer.
 */
export const LEGAL_CONTACT = {
  entity: 'Nexora Softwares',
  address:
    '1st Floor, KSM Complex, 399/1, K Channasandra Main Rd, Sakamma Muniyappa Layout, Horamavu Post, Kalkere, Bengaluru, Karnataka 560043',
  email: 'cs@cloudbills.in',
  phone: '+91 88805 22522',
  phoneHref: 'tel:+918880522522',
  gstin: '29AOYPM2785A2ZD',
  updated: '21 December 2026',
} as const;

/** The three documents a customer must be able to read before paying. */
export const PAYMENT_POLICIES = [
  { path: '/terms', label: 'Terms of service' },
  { path: '/refund', label: 'Refund & cancellation policy' },
  { path: '/privacy', label: 'Privacy policy' },
] as const;

export interface LegalSection {
  id: string;
  label: string;
  paras: string[];
  bullets?: string[];
}

export interface LegalDoc {
  kicker: string;
  title: string;
  lede: string;
  sections: LegalSection[];
}

const { address, email, entity, gstin, phone } = LEGAL_CONTACT;

const CONTACT_PARAS = [
  `${entity} — ${address}. GSTIN ${gstin}.`,
  `Questions about this document: email ${email} or call / WhatsApp ${phone}. Support also runs through the ticket screen inside your workspace, where you can attach screenshots.`,
];

export const TERMS_DOC: LegalDoc = {
  kicker: 'Legal',
  title: 'Terms of service',
  lede: 'The agreement between you and Nexora Softwares when you use CloudBills — what a subscription covers, who owns the books, and what each side is responsible for.',
  sections: [
    {
      id: 'agreement',
      label: 'The agreement',
      paras: [
        `These terms are an agreement between you (the person or firm opening the account) and ${entity}, a proprietary firm in Bengaluru, Karnataka, for the use of CloudBills at cloudbills.in. By creating an account or paying for a subscription you accept them, so please read them once properly.`,
        'CloudBills is software that runs in your browser: GST invoices, a Tally-style day book, ledgers, inventory, financial statements and the working papers for GST returns. It is supplied as a subscription — you are buying access to the service, not a copy of the software.',
      ],
    },
    {
      id: 'your-account',
      label: 'Your account and your entries',
      paras: [
        'You register with your own email address and keep your password private. Each workspace belongs to the account that created it, and you are responsible for the entries made in it and the invoices raised from it.',
      ],
      bullets: [
        'Enter your correct business details, GSTIN and state — invoices and return working papers are built from what you type.',
        'The Individual plan covers one business workspace. A chartered accountant runs client firms from the CA firm console on the CA Firm plan.',
        `Tell us promptly at ${email} if you believe someone else has used your sign-in.`,
      ],
    },
    {
      id: 'plans-and-payment',
      label: 'Plans, prices and payment',
      paras: [
        'The plans are published on the pricing page: Individual at ₹500 a month or ₹4,000 a year, CA Firm at ₹2,000 a month or ₹20,000 a year. GST is extra where applicable and is shown when you pay. Prices are in Indian rupees. We can change published prices with notice; a period you have already paid for is not re-priced.',
        'Payment is made from your subscription screen and covers the next month or year. You start each new period yourself: no card is charged automatically and there is no auto-renewal, so the subscription runs to the end of the period you paid for and stops there unless you pay again.',
      ],
    },
    {
      id: 'trial',
      label: 'The free trial',
      paras: [
        'Every new account starts with a 7-day free trial and no card is required, with the full product open to you so you can decide. When the trial or a paid period ends, the workspace shows as expired and, after the grace period shown on your subscription screen, it can be deactivated. Your books are not deleted while the account stays open, and you can download them from the Data & backup screen at any time.',
      ],
    },
    {
      id: 'your-data',
      label: 'Your data stays yours',
      paras: [
        'The books you enter are yours. You can export them whenever you like as a JSON backup, and the optional Google Drive backup writes a copy into your own Drive.',
        `We process that data only to run, secure and support the service, as the privacy policy sets out. We do not sell it, we show no advertising, and we do not use your books or documents to train anything.`,
      ],
    },
    {
      id: 'acceptable-use',
      label: 'Acceptable use',
      paras: ['CloudBills is for keeping the records of a real business. You agree not to:'],
      bullets: [
        'raise invoices that hide or invent a transaction, use a GSTIN that is not yours, or book entries that misstate a business;',
        'try to break into, overload or interfere with the service, or probe other accounts;',
        'upload files you have no right to share, or anything unlawful, obscene or defamatory;',
        'resell or sublicense access without our written agreement.',
      ],
    },
    {
      id: 'what-we-do-not-do',
      label: 'What CloudBills does not do',
      paras: [
        'CloudBills does not submit anything to the GST portal or the IRP. It prepares GSTR-1 as JSON for the portal’s offline utility, imports GSTR-2B for reconciliation and computes GSTR-3B liability. You upload and file on the portal and pay the tax there.',
      ],
      bullets: [
        'It is software, not accounting or tax advice. The reports are working papers; the return is signed and filed by you or your CA.',
        'GST rates, rules and due dates change. Check the current notifications before you file.',
        'It runs in the browser and needs an internet connection; there is no offline desktop mode.',
        'We are not a party to payments between you and your customers, and we never hold your money.',
      ],
    },
    {
      id: 'support',
      label: 'Availability and support',
      paras: [
        `The service runs on third-party hosting and we work to keep it available every day of your paid term, but we do not promise a fixed uptime percentage. Support runs through the in-app ticket screen and at ${email} or ${phone}, Monday to Saturday. Where we can, planned maintenance is announced inside the app beforehand.`,
      ],
    },
    {
      id: 'cancellation',
      label: 'Cancellation and refunds',
      paras: [
        'You can stop using CloudBills at any time and nothing renews behind your back. Money back is governed by our cancellation and refund policy, which forms part of these terms — including the 7-day money-back window on the first payment of a new subscription.',
      ],
    },
    {
      id: 'ownership',
      label: 'Who owns the software',
      paras: [
        `CloudBills, its name, mark, screens and code belong to ${entity}. Your subscription gives you the right to use it while it is paid up. Suggestions you send us help improve the product; your ledger, your documents and your invoice designs stay yours.`,
      ],
    },
    {
      id: 'suspension',
      label: 'Suspension and closing an account',
      paras: [
        'We can warn, suspend or close an account that breaks these terms, that is used to raise fraudulent invoices, or where we must for legal reasons — and we tell you why where we are allowed to. You can ask us to close your account at any time; download your books first. Where a refund is due under the policy, the policy applies even if we close the account.',
      ],
    },
    {
      id: 'liability',
      label: 'Responsibility and its limits',
      paras: [
        'We provide the service with reasonable care and skill. A ledger is only as good as what goes into it: you are answerable to the tax authority for your own entries and filings, and we are not liable for tax, interest or penalties that arise from incorrect data or from a return you submitted.',
        'To the extent Indian law allows, our total responsibility for claims arising from your use of CloudBills is limited to the subscription fees you paid us in the 12 months before the claim. Nothing here limits liability that cannot be limited by law, and nothing takes away a refund the policy gives you.',
      ],
    },
    {
      id: 'changes',
      label: 'Changes to these terms',
      paras: [
        'When these terms change we update this page and its “last updated” date, and note a change that affects the product or your rights inside the app. If a clause is ever unenforceable, the rest of the terms still stand.',
      ],
    },
    {
      id: 'law',
      label: 'Governing law',
      paras: [
        'These terms are governed by the law of India. Any dispute is subject to the jurisdiction of the courts at Bengaluru, Karnataka.',
      ],
    },
    {
      id: 'contact',
      label: 'Contact',
      paras: CONTACT_PARAS,
    },
  ],
};

export const REFUND_DOC: LegalDoc = {
  kicker: 'Legal',
  title: 'Cancellation & refund policy',
  lede: 'How to stop your CloudBills subscription, what happens to your books, and when money comes back — with the timelines we actually keep.',
  sections: [
    {
      id: 'who-we-are',
      label: 'Who this policy is from',
      paras: [
        `CloudBills is a browser-based GST billing and accounting subscription operated by ${entity}, ${address}, GSTIN ${gstin}. This policy covers the subscriptions sold at cloudbills.in. It applies alongside our terms of service and privacy policy.`,
      ],
    },
    {
      id: 'what-you-buy',
      label: 'What you are buying',
      paras: [
        'A subscription is access to online software for a month or a year. No physical goods are shipped, so there is nothing to deliver, exchange or return: your workspace is ready as soon as the payment succeeds. A 7-day free trial comes with every new account and is never charged.',
      ],
    },
    {
      id: 'renewals',
      label: 'Renewals — nothing is automatic',
      paras: [
        'You pay for the next period yourself from the subscription screen. There is no auto-renewal and no card or UPI mandate that charges you again, so cancelling is simply a matter of not paying the next cycle.',
      ],
    },
    {
      id: 'how-to-cancel',
      label: 'How to cancel',
      paras: [
        'There is no cancellation form and nothing to switch off. Tell us which of the two you want:',
      ],
      bullets: [
        'To stop at the end of your term: pay nothing further. You keep full access until the last day you paid for.',
        `To close the account now: write to ${email} from your registered email, or raise a ticket from the support screen in your workspace.`,
        'Before you close, download your books from the Data & backup screen — the JSON export is yours to keep and reopen.',
        'Your data is not deleted the moment you stop paying; it is removed when the account is closed, on the schedule in the privacy policy.',
      ],
    },
    {
      id: 'money-back',
      label: '7-day money-back on your first payment',
      paras: [
        'If you pay for a new CloudBills subscription and find it is not right for your business, tell us within 7 days of that payment and we refund that invoice in full. This applies once per account, to the first payment of your first paid subscription.',
      ],
    },
    {
      id: 'not-refundable',
      label: 'What is not refundable',
      paras: ['These are the cases where we are not able to send money back:'],
      bullets: [
        'Payments made more than 7 days ago, and renewal payments. Unused time on those is not converted to cash — you keep the access you paid for, or simply do not renew.',
        'The free trial, because you were never charged for it.',
        'Amounts you owe us for a period already used, and any taxes, penalties or interest imposed on your business by a tax authority.',
        'Losses that follow from data you entered yourself, or from a return you filed on the GST portal.',
      ],
    },
    {
      id: 'how-to-request',
      label: 'How to request a refund',
      paras: [
        `Email ${email} (or raise a ticket inside the app) from the address on the account, with the plan you bought, the date and the payment or invoice reference, and what went wrong. We reply with the outcome within 2 business days; we may ask one clarifying question, and we do not make you jump through forms.`,
      ],
    },
    {
      id: 'processing',
      label: 'How long a refund takes',
      paras: [
        'Once we confirm a refund, it is initiated to the original payment method within 5–7 business days. Cards and UPI can take a few more working days to appear on your statement, depending on your bank — we cannot speed up that last part, but we will confirm the reference so you can chase it.',
        'Refunds go back the way the money came. We charge no cancellation or restocking fee, and we do not deduct a gateway fee from a refund owed under this policy.',
      ],
    },
    {
      id: 'failed-payments',
      label: 'Failed, duplicate and debited-but-unseen payments',
      paras: [
        'Online payments are handled by our payment gateway and your bank or UPI app. If a payment was debited but the subscription did not open, or the same amount was captured twice, we credit the extra amount back to the original payment method once we have verified it — usually within 3–5 business days. Write to us with the date, amount and the reference from your bank statement.',
      ],
    },
    {
      id: 'disputes',
      label: 'Disputes with your bank',
      paras: [
        'Please come to us before raising a chargeback or dispute — we answer within 2 business days and honour the refunds this policy promises. If a dispute is already open, we will work with your bank, and a valid claim under this policy is not weakened because you went through your bank first.',
      ],
    },
    {
      id: 'changes',
      label: 'Changes to this policy',
      paras: [
        'If this policy changes, this page and its “last updated” date are revised. A refund request is judged under the version in force when the payment was made.',
      ],
    },
    {
      id: 'contact',
      label: 'Contact',
      paras: CONTACT_PARAS,
    },
  ],
};
