CREATE TABLE `account_groups` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`name` text NOT NULL,
	`group` text NOT NULL,
	`parent_group_id` integer,
	`is_system` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `account_groups_uq` ON `account_groups` (`client_firm_id`,`name`);--> statement-breakpoint
CREATE TABLE `audit_events` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer,
	`actor_user_id` integer,
	`actor_name` text NOT NULL,
	`actor_role` text NOT NULL,
	`action` text NOT NULL,
	`entity_type` text,
	`entity_id` text,
	`detail` text,
	`prev_hash` text,
	`hash` text,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `audit_firm_idx` ON `audit_events` (`client_firm_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `ca_firms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`name` text NOT NULL,
	`code` text NOT NULL,
	`gstin` text,
	`email` text,
	`phone` text,
	`address` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ca_firms_code_uq` ON `ca_firms` (`code`);--> statement-breakpoint
CREATE TABLE `client_firms` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ca_firm_id` integer NOT NULL,
	`name` text NOT NULL,
	`code` text NOT NULL,
	`gstin` text,
	`pan` text,
	`state_code` text DEFAULT '27' NOT NULL,
	`address` text,
	`email` text,
	`phone` text,
	`registration_type` text DEFAULT 'regular' NOT NULL,
	`is_utgst` integer DEFAULT 0 NOT NULL,
	`books_begin_from` text DEFAULT '2026-04-01' NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`ca_firm_id`) REFERENCES `ca_firms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `client_firms_code_uq` ON `client_firms` (`code`);--> statement-breakpoint
CREATE INDEX `client_firms_ca_idx` ON `client_firms` (`ca_firm_id`);--> statement-breakpoint
CREATE TABLE `company_pins` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ca_firm_id` integer NOT NULL,
	`user_id` integer NOT NULL,
	`client_firm_id` integer NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`ca_firm_id`) REFERENCES `ca_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `company_pins_uq` ON `company_pins` (`user_id`,`client_firm_id`);--> statement-breakpoint
CREATE INDEX `company_pins_user_idx` ON `company_pins` (`user_id`);--> statement-breakpoint
CREATE TABLE `gst_rates` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`effective_from` text NOT NULL,
	`effective_to` text,
	`rate` real NOT NULL,
	`description` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `gst_rates_from_idx` ON `gst_rates` (`effective_from`);--> statement-breakpoint
CREATE TABLE `items` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`name` text NOT NULL,
	`alias` text,
	`unit_id` integer,
	`hsn` text,
	`gst_rate` real DEFAULT 18 NOT NULL,
	`cess_rate` real DEFAULT 0 NOT NULL,
	`taxability` text DEFAULT 'RATE' NOT NULL,
	`opening_qty` real DEFAULT 0 NOT NULL,
	`opening_rate` real DEFAULT 0 NOT NULL,
	`reorder_level` real DEFAULT 0 NOT NULL,
	`godown` text,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `items_name_uq` ON `items` (`client_firm_id`,`name`);--> statement-breakpoint
CREATE TABLE `ledgers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`name` text NOT NULL,
	`alias` text,
	`group_id` integer NOT NULL,
	`group` text NOT NULL,
	`opening_balance` real DEFAULT 0 NOT NULL,
	`opening_is_credit` integer DEFAULT 0 NOT NULL,
	`gstin` text,
	`state_code` text,
	`registration_type` text,
	`is_system` integer DEFAULT 0 NOT NULL,
	`is_active` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`group_id`) REFERENCES `account_groups`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `ledgers_name_uq` ON `ledgers` (`client_firm_id`,`name`);--> statement-breakpoint
CREATE INDEX `ledgers_group_idx` ON `ledgers` (`client_firm_id`,`group`);--> statement-breakpoint
CREATE TABLE `postings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`voucher_id` integer NOT NULL,
	`client_firm_id` integer NOT NULL,
	`date` text NOT NULL,
	`ledger_id` integer NOT NULL,
	`ledger_name` text NOT NULL,
	`ledger_group` text NOT NULL,
	`debit` real DEFAULT 0 NOT NULL,
	`credit` real DEFAULT 0 NOT NULL,
	`narration` text,
	FOREIGN KEY (`voucher_id`) REFERENCES `vouchers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ledger_id`) REFERENCES `ledgers`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `postings_firm_ledger_date_idx` ON `postings` (`client_firm_id`,`ledger_id`,`date`);--> statement-breakpoint
CREATE INDEX `postings_voucher_idx` ON `postings` (`voucher_id`);--> statement-breakpoint
CREATE TABLE `return_filings` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`snapshot_id` integer,
	`period` text NOT NULL,
	`form` text NOT NULL,
	`arn` text NOT NULL,
	`filed_on` text NOT NULL,
	`is_nil` integer DEFAULT 0 NOT NULL,
	`liability` real DEFAULT 0 NOT NULL,
	`remarks` text,
	`status` text DEFAULT 'filed' NOT NULL,
	`reopen_reason` text,
	`reopened_at` text,
	`recorded_by_user_id` integer,
	`recorded_at` text NOT NULL,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`snapshot_id`) REFERENCES `return_snapshots`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`recorded_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `return_filings_uq` ON `return_filings` (`client_firm_id`,`period`,`form`);--> statement-breakpoint
CREATE INDEX `return_filings_firm_idx` ON `return_filings` (`client_firm_id`,`status`);--> statement-breakpoint
CREATE TABLE `return_snapshots` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`period` text NOT NULL,
	`fy_label` text NOT NULL,
	`book_hash` text NOT NULL,
	`payload` text NOT NULL,
	`documents` integer DEFAULT 0 NOT NULL,
	`cancelled_documents` integer DEFAULT 0 NOT NULL,
	`taxable` real DEFAULT 0 NOT NULL,
	`cgst` real DEFAULT 0 NOT NULL,
	`sgst` real DEFAULT 0 NOT NULL,
	`igst` real DEFAULT 0 NOT NULL,
	`cess` real DEFAULT 0 NOT NULL,
	`payable` real DEFAULT 0 NOT NULL,
	`schema_version` integer DEFAULT 1 NOT NULL,
	`note` text,
	`created_by_user_id` integer,
	`created_at` text NOT NULL,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `return_snapshots_firm_period_idx` ON `return_snapshots` (`client_firm_id`,`period`);--> statement-breakpoint
CREATE TABLE `sessions` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` integer NOT NULL,
	`active_client_firm_id` integer,
	`impersonation_reason` text,
	`created_at` text NOT NULL,
	`expires_at` text NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `sessions_user_idx` ON `sessions` (`user_id`);--> statement-breakpoint
CREATE TABLE `units` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`name` text NOT NULL,
	`uqc` text,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `units_uq` ON `units` (`client_firm_id`,`name`);--> statement-breakpoint
CREATE TABLE `users` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`ca_firm_id` integer NOT NULL,
	`email` text NOT NULL,
	`name` text NOT NULL,
	`role` text NOT NULL,
	`password_hash` text NOT NULL,
	`default_client_firm_id` integer,
	`is_active` integer DEFAULT 1 NOT NULL,
	`last_login_at` text,
	`created_at` text NOT NULL,
	FOREIGN KEY (`ca_firm_id`) REFERENCES `ca_firms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `users_email_uq` ON `users` (`email`);--> statement-breakpoint
CREATE TABLE `voucher_lines` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`voucher_id` integer NOT NULL,
	`seq` integer NOT NULL,
	`item_id` integer,
	`ledger_id` integer,
	`ledger_name` text NOT NULL,
	`description` text,
	`quantity` real,
	`unit_id` integer,
	`rate` real,
	`taxable` real DEFAULT 0 NOT NULL,
	`gst_rate` real DEFAULT 0 NOT NULL,
	`cess_rate` real DEFAULT 0 NOT NULL,
	`taxability` text DEFAULT 'RATE' NOT NULL,
	`godown` text,
	`batch_number` text,
	`exp_date` text,
	`serial_numbers` text,
	FOREIGN KEY (`voucher_id`) REFERENCES `vouchers`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`item_id`) REFERENCES `items`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`ledger_id`) REFERENCES `ledgers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`unit_id`) REFERENCES `units`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE INDEX `voucher_lines_voucher_idx` ON `voucher_lines` (`voucher_id`);--> statement-breakpoint
CREATE TABLE `voucher_series` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`type` text NOT NULL,
	`fy_label` text NOT NULL,
	`last_seq` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `voucher_series_uq` ON `voucher_series` (`client_firm_id`,`type`,`fy_label`);--> statement-breakpoint
CREATE TABLE `vouchers` (
	`id` integer PRIMARY KEY AUTOINCREMENT NOT NULL,
	`client_firm_id` integer NOT NULL,
	`type` text NOT NULL,
	`number` text NOT NULL,
	`date` text NOT NULL,
	`fy_label` text NOT NULL,
	`ref_number` text,
	`party_ledger_id` integer,
	`party_name` text,
	`narration` text,
	`place_of_supply_code` text,
	`supply_type` text,
	`subtotal` real DEFAULT 0 NOT NULL,
	`cgst` real DEFAULT 0 NOT NULL,
	`sgst` real DEFAULT 0 NOT NULL,
	`igst` real DEFAULT 0 NOT NULL,
	`cess` real DEFAULT 0 NOT NULL,
	`round_off` real DEFAULT 0 NOT NULL,
	`total` real DEFAULT 0 NOT NULL,
	`status` text DEFAULT 'saved' NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`created_by_user_id` integer,
	`created_at` text NOT NULL,
	`altered_by_user_id` integer,
	`altered_at` text,
	`alter_reason` text,
	`cancelled_by_user_id` integer,
	`cancelled_at` text,
	`cancel_reason` text,
	FOREIGN KEY (`client_firm_id`) REFERENCES `client_firms`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`party_ledger_id`) REFERENCES `ledgers`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`created_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`altered_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action,
	FOREIGN KEY (`cancelled_by_user_id`) REFERENCES `users`(`id`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `vouchers_number_uq` ON `vouchers` (`client_firm_id`,`type`,`number`);--> statement-breakpoint
CREATE INDEX `vouchers_firm_date_idx` ON `vouchers` (`client_firm_id`,`date`);