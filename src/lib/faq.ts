export interface FaqItem {
  q: string;
  a: string;
}

export const HOME_FAQS: FaqItem[] = [
  {
    q: 'What is CloudBills?',
    a: 'CloudBills is browser-based GST billing and accounting software for GST-registered businesses in India and for the chartered accountants (CAs) who keep their books. It covers GST invoices, a Tally-style day book, ledgers, financial statements and GST return working papers, with nothing to install.',
  },
  {
    q: 'What is GST, and does CloudBills file it for me?',
    a: 'GST (Goods and Services Tax) is the tax India levies on the sale of goods and services. A sale inside your state splits into CGST + SGST; a sale across states carries IGST, and every line needs an HSN (Harmonised System of Nomenclature) code and a rate. CloudBills works out that split on each invoice and prepares GSTR-1 as a JSON file for the GST portal\u2019s offline utility, imports GSTR-2B for reconciliation and computes your GSTR-3B liability. It does not connect to the GST portal \u2014 you upload and submit there.',
  },
  {
    q: 'Do I need to have used Tally or BUSY before?',
    a: 'No. If your staff already know Tally-style function keys (F8 for a sales voucher, Alt+F9 for a delivery challan, F3 to switch company, Alt+G to jump), CloudBills keeps them. If you are starting fresh, every voucher also works with an ordinary keyboard and mouse in the browser.',
  },
  {
    q: 'Can I bring my existing books across?',
    a: 'Yes. Import a BUSY-style .DAT export with field mapping, or bring Tally data in as XML or CSV. You can take a JSON backup of your CloudBills books at any time.',
  },
  {
    q: 'Does CloudBills work on a phone or offline?',
    a: 'CloudBills runs in any modern browser on a computer, tablet or phone, and saves your books to a cloud workspace tied to your account. There is no desktop or mobile app to install, so it needs an internet connection while you work.',
  },
  {
    q: 'How much does CloudBills cost?',
    a: 'The Individual plan is \u20b94,000 a year (or \u20b9500 a month) and the CA Firm plan is \u20b920,000 a year (or \u20b92,000 a month), in INR plus GST where applicable. Every plan starts with a 7-day free trial and no card is required.',
  },
  {
    q: 'Who builds CloudBills?',
    a: 'CloudBills is built and supported by Nexora Softwares, a software company in India. Support runs through the in-app support tickets (with screenshots) and the contact details published in our privacy policy.',
  },
];

export const PRICING_FAQS: FaqItem[] = [
  {
    q: 'What does the 7-day trial include?',
    a: 'Every plan starts with a 7-day free trial and no card is required. The workspace opens with sample books you can explore and replace with your own.',
  },
  {
    q: 'Is GST included in the price?',
    a: 'Prices are shown in INR. GST is extra where applicable.',
  },
  {
    q: 'Can I change between monthly and yearly billing?',
    a: 'Yes. Choose the cycle when you start, and switch between monthly and yearly from your subscription screen without calling sales.',
  },
  {
    q: 'What is a business workspace?',
    a: 'A workspace holds one company\u2019s books: its masters, vouchers, GSTIN and returns. The Individual plan includes one business workspace per account.',
  },
  {
    q: 'I am a chartered accountant with many clients. Which plan is for me?',
    a: 'The CA Firm plan (\u20b92,000 a month or \u20b920,000 a year, plus GST where applicable) adds the CA firm portal: a firm-level dashboard, client firms, bulk voucher entry and client subscription controls. You still sign in through one form \u2014 the email on your firm record takes you to the firm console.',
  },
];
