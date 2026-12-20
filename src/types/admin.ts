export type ISODate = string;
export type ISODateTime = string;
export type BillingCycle = 'monthly' | 'yearly';
export type PlanTier = 'starter' | 'professional' | 'enterprise' | 'ca_multi_firm';

export type SubscriptionStatus =
  | 'active'
  | 'trial'
  | 'expiring'
  | 'expired'
  | 'payment_pending'
  | 'deactivated';

/**
 * P-008 / P-197 — what the owner has done with the company itself, which is not
 * the billing state above. `shut` is Tally's Alt+F4 (books closed for the day,
 * everything still there), `archived` is the retention shelf.
 */
export type CompanyStatus = 'active' | 'shut' | 'archived';

/**
 * J-3 — a login a person signs in with. `passwordDigest` is the only form the secret ever takes in
 * state, in a JSON backup, or in the cloud workspace document; the plaintext exists for the seconds
 * it is on screen being issued and is then gone. See `lib/credentials.ts`.
 */
export interface ClientUser {
  id: string;
  name: string;
  loginId: string;
  passwordDigest: string;
  /** Issued by the firm, so the holder must set their own before the books open. */
  mustChangePassword?: boolean;
  passwordSetAt?: ISODateTime;
  createdAt: ISODate;
}

export interface TenantClient {
  id: string;
  businessName: string;
  /** The short code the F3 company list shows; unique inside the account. */
  shortCode?: string;
  /** The day the company's financial year starts, as entered when it was created. */
  financialYearStart?: ISODate;
  address?: string;
  /** Company profile details edited on the Company profile screen. */
  businessType?: string;
  pan?: string;
  addressLine2?: string;
  city?: string;
  pincode?: string;
  ownerName: string;
  mobile: string;
  email: string;
  gstin: string;
  stateCode: string;
  planTier: PlanTier;
  billingCycle: BillingCycle;
  trialStartedAt: ISODate | null;
  trialEndsAt: ISODate | null;
  nextDueDate: ISODate | null;
  lastPaidAt: ISODate | null;
  amountDue: number;
  paymentPending: boolean;
  autoRenew: boolean;
  isActive: boolean;
  createdAt: ISODate;
  /** P-008 / P-197 — company lifecycle kept beside the billing flags. */
  companyStatus?: CompanyStatus;
  shutAt?: ISODateTime;
  shutReason?: string;
  reopenedAt?: ISODateTime;
  archivedAt?: ISODateTime;
  credentials: {
    portalId: string;
    /** J-3 — salted digest, never the password. */
    passwordDigest: string;
    mustChangePassword?: boolean;
    passwordSetAt?: ISODateTime;
    dbName: string;
  };
  notes?: string;
  caFirmId?: string;
  users?: ClientUser[];
}

export type FirmMemberRole = 'principal' | 'partner' | 'senior' | 'clerk';

/** A person inside the practice (blueprint §4 level L2/L3) with a firm login. */
export interface CaFirmMember {
  id: string;
  name: string;
  role: FirmMemberRole;
  loginId: string;
  /** J-3 — salted digest. */
  passwordDigest: string;
  mustChangePassword?: boolean;
  mobile?: string;
  email?: string;
  active: boolean;
  /** 'all' or a list of client ids this member may open. */
  scope?: 'all' | string[];
  /** Permission tokens beyond the role default (blueprint §8.2). */
  extraPermissions?: string[];
  createdAt: ISODate;
  lastSeenAt?: ISODateTime;
}

export interface CaFirm {
  id: string;
  name: string;
  ownerName: string;
  mobile: string;
  email: string;
  loginId: string;
  /** J-3 — salted digest of the practice super login. */
  passwordDigest: string;
  mustChangePassword?: boolean;
  passwordSetAt?: ISODateTime;
  active: boolean;
  createdAt: ISODate;
  maxClients: number;
  /** F-01 firm identity: what the client sees on shared documents. */
  pan?: string;
  tan?: string;
  addressLine?: string;
  city?: string;
  pincode?: string;
  website?: string;
  tagline?: string;
  /** Shown to clients as "Managed by …" on their header. */
  clientHeaderNote?: string;
  members?: CaFirmMember[];
  /** F-21 practice-level compliance overrides: owner, status and extension notes. */
  complianceNotes?: {
    clientId: string;
    period: string;
    owner?: string;
    status?: 'not-started' | 'in-progress' | 'ready' | 'filed';
    note?: string;
    extensionRef?: string;
  }[];
  /** F-05 principal handover target. */
  principalTransfer?: { toMemberId: string; initiatedAt: ISODateTime; expiresAt: ISODateTime };
}

export interface CaFirmSession {
  caFirmId: string;
  expiresAt: number;
  /** Set when a practice member signs in with their own login instead of the super login. */
  memberId?: string;
  memberName?: string;
  memberRole?: FirmMemberRole;
}

export interface PlanConfig {
  tier: PlanTier;
  name: string;
  tagline: string;
  monthlyPrice: number;
  yearlyPrice: number;
  discountPercent: number;
  defaultCycle: BillingCycle;
  features: string[];
  highlighted: boolean;
}

export interface ReminderRule {
  id: string;
  offsetDays: number;
  label: string;
  enabled: boolean;
}

export interface NotificationSettings {
  upiId: string;
  payeeName: string;
  /**
   * J-3 — the console PIN as a salted digest. The screen that changes it can no longer read the old
   * value back, which is the point: it must know it, and if it forgets, the only way in is the
   * factory reset the same screen offers. `constants.DEMO_PIN` still opens a fresh installation only
   * while demo mode is on; a production deployment rejects that digest.
   */
  adminPinDigest: string;
  autoDeactivateExpired: boolean;
  autoTrialExpiry: boolean;
  autoReminders: boolean;
  gracePeriodDays: number;
}

export interface ReminderLogEntry {
  id: string;
  clientId: string;
  clientName: string;
  ruleId: string;
  ruleLabel: string;
  periodKey: string;
  phone: string;
  message: string;
  waUrl: string;
  sentAt: ISODateTime;
}

export interface ReminderCandidate {
  client: TenantClient;
  plan: PlanConfig;
  rule: ReminderRule;
  periodKey: string;
  dueDate: ISODate;
  amount: number;
  phone: string;
  message: string;
  waUrl: string;
  upiUrl: string;
}

export interface AdminSession {
  expiresAt: number;
}
