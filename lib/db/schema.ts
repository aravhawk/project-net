import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  serial,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { ROLES } from "../roles";

/**
 * Single source of truth for the database. Feature code must not define tables elsewhere.
 * Timestamps are timestamptz. Ids are uuid. Soft deletes use deleted_at; moderation hides use hidden_at.
 */

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });
const ts = (name: string) => timestamp(name, { withTimezone: true, mode: "date" });
const createdAt = () => ts("created_at").notNull().defaultNow();

export type Link = { label: string; url: string };

// ---------------------------------------------------------------- enums
export const roleEnum = pgEnum("role", ROLES);
export const userStatusEnum = pgEnum("user_status", [
  "pending_verification",
  "active",
  "suspended",
  "banned",
  "deleted", // tombstone after the deletion grace period; PII purged, row kept only while it has invitees (lineage)
]);
export const nameStatusEnum = pgEnum("name_status", ["unchecked", "auto_ok", "pending", "approved", "rejected"]);
export const inviteStatusEnum = pgEnum("invite_status", ["open", "redeemed", "expired", "revoked"]);
export const providerEnum = pgEnum("verification_provider", ["github", "orcid", "domain"]);
export const entryKindEnum = pgEnum("entry_kind", ["project", "update", "research", "ask", "note"]);
export const projectStatusEnum = pgEnum("project_status", ["idea", "building", "shipped", "paused", "archived"]);
export const spaceRoleEnum = pgEnum("space_role", ["member", "steward"]);
export const uploadPurposeEnum = pgEnum("upload_purpose", ["avatar", "cover", "inline"]);
export const uploadStatusEnum = pgEnum("upload_status", ["pending", "held", "approved", "rejected"]);
export const flagTargetEnum = pgEnum("flag_target", ["entry", "comment", "user"]);
export const flagReasonEnum = pgEnum("flag_reason", ["spam", "abuse", "off_topic", "unsafe", "impersonation", "other"]);
export const flagOutcomeEnum = pgEnum("flag_outcome", ["upheld", "dismissed"]);
export const reviewStatusEnum = pgEnum("review_status", ["pending", "approved", "rejected"]);
export const agentKindEnum = pgEnum("agent_kind", ["ship_it", "remix", "launch_kit", "portfolio", "weekend_recap"]);
export const agentRunStatusEnum = pgEnum("agent_run_status", ["queued", "running", "needs_input", "done", "failed", "cancelled"]);
export const agentSandboxStatusEnum = pgEnum("agent_sandbox_status", ["active", "closing", "closed"]);
export const notificationTypeEnum = pgEnum("notification_type", [
  "comment", // someone commented on your entry
  "reply", // someone replied to your comment
  "mention",
  "signal",
  "follow",
  "invitee_joined",
  "project_update", // a project you watch posted an update
  "answer_accepted",
  "collaborator_added",
  "remix", // someone remixed your project
  "weekend_win", // your Build Weekend entry placed
  "moderation", // content hidden/restored, name review outcome, etc.
]);

// ---------------------------------------------------------------- members
export const users = pgTable(
  "users",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    memberNo: serial("member_no").notNull().unique(),
    /** Clerk user id, or "dev:<email>" in development auth. Null for pre-provisioned administrators until first sign-in. */
    identityId: text("identity_id").unique(),
    email: text("email").notNull().unique(), // stored lowercase
    handle: text("handle").notNull().unique(), // [a-z0-9_]{3,24}, lowercase
    legalName: text("legal_name").notNull(), // official name, always displayed
    nameStatus: nameStatusEnum("name_status").notNull().default("unchecked"),
    nameChangedAt: ts("name_changed_at"),
    bio: text("bio"),
    location: text("location"),
    pronouns: text("pronouns"),
    links: jsonb("links").$type<Link[]>().notNull().default([]),
    avatarUploadId: uuid("avatar_upload_id"),
    currentProjectId: uuid("current_project_id"),
    role: roleEnum("role").notNull().default("member"),
    status: userStatusEnum("status").notNull().default("pending_verification"),
    invitedById: uuid("invited_by_id"),
    inviteId: uuid("invite_id"),
    /** Adjustment to the 10-slot cap (administrator grants or abuse penalties). Mirrors sum(slot_grants.delta). */
    extraSlots: integer("extra_slots").notNull().default(0),
    /**
     * Set when a member leaves outreach. Only invitations created from this moment count against the 10-slot cap, so
     * what they sent while on outreach is no longer held against them; those invitations stay valid and can still be accepted.
     */
    inviteResetAt: ts("invite_reset_at"),
    cocAcceptedAt: ts("coc_accepted_at"),
    /** Set at registration: the member accepted the Terms and Privacy Policy and confirmed they are at least 13. */
    termsAcceptedAt: ts("terms_accepted_at"),
    ageConfirmedAt: ts("age_confirmed_at"),
    /** Set when the member asks to delete their account. Purged by cron after 30 days unless cancelled. */
    deletionRequestedAt: ts("deletion_requested_at"),
    /** When the last purge of this account failed. Failed accounts queue behind the others, so five stuck ones cannot starve every later erasure. */
    purgeFailedAt: ts("purge_failed_at"),
    /** Clerk's `updated_at` of the newest user update applied to this row, so a delayed older update cannot restore an old email. */
    clerkRevision: bigint("clerk_revision", { mode: "number" }),
    activatedAt: ts("activated_at"),
    onboardedAt: ts("onboarded_at"),
    lastSeenAt: ts("last_seen_at"),
    /** Tokens built with the agents, all kinds summed (cache of sum(agent_requests)). Shown on the profile unless hidden. */
    lifetimeTokens: bigint("lifetime_tokens", { mode: "number" }).notNull().default(0),
    hideLifetimeTokens: boolean("hide_lifetime_tokens").notNull().default(false),
    createdAt: createdAt(),
  },
  (t) => [
    index("users_invited_by_idx").on(t.invitedById),
    // Newest members on /home (recentMembers).
    index("users_activated_idx")
      .on(t.activatedAt.desc().nullsFirst(), t.id)
      .where(sql`${t.activatedAt} is not null`),
  ],
);

export const invites = pgTable(
  "invites",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    code: text("code").notNull().unique(), // PN-XXXX-XXXX (Crockford base32)
    issuerId: uuid("issuer_id").notNull(),
    boundEmail: text("bound_email"), // lowercase; if set only this email may redeem
    note: text("note"), // private note for the issuer ("Ada from the robotics lab")
    status: inviteStatusEnum("status").notNull().default("open"),
    /** Email that started redemption (set at /join before auth handoff). */
    reservedEmail: text("reserved_email"),
    reservedAt: ts("reserved_at"),
    redeemedById: uuid("redeemed_by_id"),
    redeemedAt: ts("redeemed_at"),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("invites_issuer_status_idx").on(t.issuerId, t.status)],
);

export const slotGrants = pgTable("slot_grants", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  delta: integer("delta").notNull(),
  reason: text("reason").notNull(),
  grantedById: uuid("granted_by_id"),
  createdAt: createdAt(),
});

export const verifications = pgTable(
  "verifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    provider: providerEnum("provider").notNull(),
    externalId: text("external_id").notNull(), // github numeric id, ORCID iD, or domain name
    handle: text("handle"), // github login, ORCID iD, domain
    profileUrl: text("profile_url"),
    providerName: text("provider_name"), // name reported by the provider, if any
    verifiedAt: ts("verified_at").notNull().defaultNow(),
  },
  (t) => [
    // One external identity can verify only one member.
    uniqueIndex("verifications_provider_external_uq").on(t.provider, t.externalId),
    index("verifications_user_idx").on(t.userId),
  ],
);

export const domainClaims = pgTable(
  "domain_claims",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    domain: text("domain").notNull(),
    token: text("token").notNull(),
    lastCheckedAt: ts("last_checked_at"),
    lastError: text("last_error"),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("domain_claims_user_domain_uq").on(t.userId, t.domain)],
);

export const nameReviews = pgTable("name_reviews", {
  id: uuid("id").primaryKey().defaultRandom(),
  userId: uuid("user_id").notNull(),
  submittedName: text("submitted_name").notNull(),
  providerNames: jsonb("provider_names").$type<string[]>().notNull().default([]),
  reason: text("reason").notNull(), // "provider_mismatch" | "no_provider_name" | "screening" | "name_change"
  status: reviewStatusEnum("status").notNull().default("pending"),
  reviewedById: uuid("reviewed_by_id"),
  reviewedAt: ts("reviewed_at"),
  createdAt: createdAt(),
});

// ---------------------------------------------------------------- spaces
export const spaces = pgTable("spaces", {
  id: uuid("id").primaryKey().defaultRandom(),
  slug: text("slug").notNull().unique(),
  name: text("name").notNull(),
  description: text("description").notNull().default(""),
  position: integer("position").notNull().default(0),
  createdById: uuid("created_by_id"),
  archivedAt: ts("archived_at"),
  createdAt: createdAt(),
});

export const spaceMembers = pgTable(
  "space_members",
  {
    spaceId: uuid("space_id").notNull(),
    userId: uuid("user_id").notNull(),
    role: spaceRoleEnum("role").notNull().default("member"),
    joinedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.spaceId, t.userId] }), index("space_members_user_idx").on(t.userId)],
);

// ---------------------------------------------------------------- content
export const entries = pgTable(
  "entries",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    kind: entryKindEnum("kind").notNull(),
    authorId: uuid("author_id").notNull(),
    spaceId: uuid("space_id").notNull(),
    /** For kind=update: the project this update belongs to. */
    parentId: uuid("parent_id"),
    title: text("title"), // required for project/research/ask; optional for update; null for note
    summary: text("summary"), // project one-liner / research abstract
    bodyMd: text("body_md").notNull().default(""),
    bodyHtml: text("body_html").notNull().default(""),
    projectStatus: projectStatusEnum("project_status"),
    tags: text("tags").array().notNull().default(sql`'{}'::text[]`),
    links: jsonb("links").$type<Link[]>().notNull().default([]),
    coverUploadId: uuid("cover_upload_id"),
    /** For kind=ask: the accepted answer comment. */
    acceptedCommentId: uuid("accepted_comment_id"),
    signalCount: integer("signal_count").notNull().default(0),
    commentCount: integer("comment_count").notNull().default(0),
    publishedAt: ts("published_at").notNull().defaultNow(),
    editedAt: ts("edited_at"),
    deletedAt: ts("deleted_at"),
    hiddenAt: ts("hidden_at"), // auto-hidden by flags or by a moderator
    createdAt: createdAt(),
    search: tsvector("search").generatedAlwaysAs(
      sql`setweight(to_tsvector('english', coalesce(title, '')), 'A') || setweight(to_tsvector('english', coalesce(summary, '')), 'B') || setweight(to_tsvector('english', coalesce(body_md, '')), 'C')`,
    ),
    /**
     * Every entry the body links to (`/e/<uuid>`, any case, also inside full URLs), for backlinks. pn_entry_links is
     * defined in drizzle/0006; matching on this indexed array replaces scanning every body with ILIKE.
     */
    linkedEntryIds: uuid("linked_entry_ids")
      .array()
      .generatedAlwaysAs(sql`pn_entry_links(body_md)`),
  },
  (t) => [
    // Feeds order by `published_at desc, id asc`. A query's `desc` means NULLS FIRST, and Postgres reads an index in
    // order only when the null ordering matches too, so these spell it out (Drizzle's index `.desc()` alone is NULLS LAST).
    index("entries_published_idx").on(t.publishedAt.desc().nullsFirst(), t.id),
    index("entries_author_idx").on(t.authorId, t.publishedAt.desc().nullsFirst(), t.id),
    index("entries_space_idx").on(t.spaceId, t.publishedAt.desc().nullsFirst(), t.id),
    index("entries_parent_idx").on(t.parentId, t.publishedAt.desc().nullsFirst(), t.id),
    index("entries_search_idx").using("gin", t.search),
    index("entries_tags_idx").using("gin", t.tags),
    index("entries_linked_idx").using("gin", t.linkedEntryIds),
    // Substring search (pg_trgm, created in drizzle/0006): titles as you type, and tags through pn_tags_text.
    index("entries_title_trgm_idx").using("gin", t.title.op("gin_trgm_ops")),
    index("entries_tags_trgm_idx").using("gin", sql`pn_tags_text(${t.tags}) gin_trgm_ops`),
  ],
);

export const entryCollaborators = pgTable(
  "entry_collaborators",
  {
    entryId: uuid("entry_id").notNull(),
    userId: uuid("user_id").notNull(),
    addedById: uuid("added_by_id"),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.userId] })],
);

export const comments = pgTable(
  "comments",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    entryId: uuid("entry_id").notNull(),
    authorId: uuid("author_id").notNull(),
    parentId: uuid("parent_id"),
    depth: integer("depth").notNull().default(0), // 0..2 (max depth 3 levels)
    bodyMd: text("body_md").notNull(),
    bodyHtml: text("body_html").notNull(),
    editedAt: ts("edited_at"),
    deletedAt: ts("deleted_at"),
    hiddenAt: ts("hidden_at"),
    createdAt: createdAt(),
  },
  (t) => [index("comments_entry_idx").on(t.entryId, t.createdAt)],
);

export const signals = pgTable(
  "signals",
  {
    entryId: uuid("entry_id").notNull(),
    userId: uuid("user_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.entryId, t.userId] }), index("signals_user_idx").on(t.userId)],
);

export const bookmarks = pgTable(
  "bookmarks",
  {
    userId: uuid("user_id").notNull(),
    entryId: uuid("entry_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [
    primaryKey({ columns: [t.userId, t.entryId] }),
    // The saved list: newest saved first, entry id as the tiebreak.
    index("bookmarks_user_created_idx").on(t.userId, t.createdAt.desc().nullsFirst(), t.entryId),
  ],
);

/** Member follows member. */
export const follows = pgTable(
  "follows",
  {
    followerId: uuid("follower_id").notNull(),
    followeeId: uuid("followee_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.followerId, t.followeeId] }), index("follows_followee_idx").on(t.followeeId)],
);

/** Member watches a project (gets its updates in Following + notifications). */
export const projectWatches = pgTable(
  "project_watches",
  {
    userId: uuid("user_id").notNull(),
    entryId: uuid("entry_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.entryId] }), index("project_watches_entry_idx").on(t.entryId)],
);

export const blocks = pgTable(
  "blocks",
  {
    userId: uuid("user_id").notNull(),
    blockedId: uuid("blocked_id").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.blockedId] })],
);

// ---------------------------------------------------------------- uploads
export const uploads = pgTable(
  "uploads",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").notNull(),
    purpose: uploadPurposeEnum("purpose").notNull(),
    storageKey: text("storage_key").notNull(),
    mime: text("mime").notNull(),
    bytes: integer("bytes").notNull(),
    width: integer("width"),
    height: integer("height"),
    status: uploadStatusEnum("status").notNull().default("pending"),
    scores: jsonb("scores").$type<Record<string, unknown>>(),
    attempts: integer("attempts").notNull().default(0),
    reviewedById: uuid("reviewed_by_id"),
    reviewedAt: ts("reviewed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("uploads_status_idx").on(t.status), index("uploads_owner_idx").on(t.ownerId)],
);

// ---------------------------------------------------------------- moderation
export const flags = pgTable(
  "flags",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    targetType: flagTargetEnum("target_type").notNull(),
    targetId: uuid("target_id").notNull(),
    userId: uuid("user_id").notNull(),
    reason: flagReasonEnum("reason").notNull(),
    detail: text("detail"),
    weight: real("weight").notNull().default(1),
    outcome: flagOutcomeEnum("outcome"),
    resolvedById: uuid("resolved_by_id"),
    resolvedAt: ts("resolved_at"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("flags_target_user_uq").on(t.targetType, t.targetId, t.userId),
    index("flags_open_idx").on(t.resolvedAt, t.targetType, t.targetId),
  ],
);

export const auditLog = pgTable(
  "audit_log",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    actorId: uuid("actor_id"), // null = system
    action: text("action").notNull(), // e.g. "invite.issue", "entry.hide", "user.suspend"
    targetType: text("target_type"),
    targetId: text("target_id"),
    meta: jsonb("meta").$type<Record<string, unknown>>().notNull().default({}),
    createdAt: createdAt(),
  },
  (t) => [index("audit_log_created_idx").on(t.createdAt.desc().nullsFirst(), t.id.desc().nullsFirst())],
);

// ---------------------------------------------------------------- notifications & limits
export const notifications = pgTable(
  "notifications",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    type: notificationTypeEnum("type").notNull(),
    actorId: uuid("actor_id"),
    entryId: uuid("entry_id"),
    commentId: uuid("comment_id"),
    data: jsonb("data").$type<Record<string, unknown>>().notNull().default({}),
    readAt: ts("read_at"),
    emailedAt: ts("emailed_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("notifications_user_idx").on(t.userId, t.createdAt.desc().nullsFirst(), t.id),
    // The unread count, polled by every open tab.
    index("notifications_unread_idx").on(t.userId).where(sql`${t.readAt} is null`),
  ],
);

export const notificationPrefs = pgTable("notification_prefs", {
  userId: uuid("user_id").primaryKey(),
  emailDigest: text("email_digest").notNull().default("daily"), // off | daily | weekly
  muted: jsonb("muted").$type<string[]>().notNull().default([]), // notification types muted in-app
  updatedAt: ts("updated_at").notNull().defaultNow(),
});

/**
 * One row per browser that turned on push notifications (Settings > Preferences). The endpoint is the push service URL
 * the browser handed out (unique: one browser profile belongs to whoever subscribed last); p256dh and auth are the
 * browser's keys for encrypting payloads. The label is a coarse device name ("Chrome on Android") for the export.
 */
export const pushSubscriptions = pgTable(
  "push_subscriptions",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    endpoint: text("endpoint").notNull().unique(),
    p256dh: text("p256dh").notNull(),
    auth: text("auth").notNull(),
    label: text("label"),
    createdAt: createdAt(),
    lastSuccessAt: ts("last_success_at"),
  },
  (t) => [index("push_subscriptions_user_idx").on(t.userId)],
);

/**
 * Notifications waiting to be pushed (lib/push/deliver.ts). notify() writes the row in the same transaction as the
 * notification, so a rolled back action leaves nothing to send; the sender runs after the response, and the maintenance
 * cron retries what it missed. `next_attempt_at` is both the claim lease and the retry time; null means never tried.
 */
export const pushOutbox = pgTable("push_outbox", {
  notificationId: uuid("notification_id").primaryKey(),
  userId: uuid("user_id").notNull(),
  attempts: integer("attempts").notNull().default(0),
  nextAttemptAt: ts("next_attempt_at"),
  createdAt: createdAt(),
});

export const rateLimits = pgTable(
  "rate_limits",
  {
    key: text("key").notNull(),
    windowStart: ts("window_start").notNull(),
    count: integer("count").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.key, t.windowStart] })],
);

// ---------------------------------------------------------------- collections, mutes, tag follows, appeals
export const collectionVisibilityEnum = pgEnum("collection_visibility", ["private", "members"]);
export const muteTargetEnum = pgEnum("mute_target", ["user", "tag"]);

/** Named groups of saved entries. "members" collections are viewable by any active member. */
export const collections = pgTable(
  "collections",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id").notNull(),
    name: text("name").notNull(),
    description: text("description"),
    visibility: collectionVisibilityEnum("visibility").notNull().default("private"),
    createdAt: createdAt(),
    updatedAt: ts("updated_at").notNull().defaultNow(),
  },
  (t) => [index("collections_owner_idx").on(t.ownerId, t.updatedAt.desc().nullsFirst(), t.id.desc().nullsFirst())],
);

export const collectionItems = pgTable(
  "collection_items",
  {
    collectionId: uuid("collection_id").notNull(),
    entryId: uuid("entry_id").notNull(),
    addedAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.collectionId, t.entryId] }), index("collection_items_entry_idx").on(t.entryId)],
);

/** Mute a member or a tag: hidden from the muter's feeds and notifications, without the other side knowing. */
export const mutes = pgTable(
  "mutes",
  {
    userId: uuid("user_id").notNull(),
    targetType: muteTargetEnum("target_type").notNull(),
    target: text("target").notNull(), // member id or lowercase tag
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.targetType, t.target] })],
);

/** Member follows a tag (its entries appear in Following). */
export const tagFollows = pgTable(
  "tag_follows",
  {
    userId: uuid("user_id").notNull(),
    tag: text("tag").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.tag] }), index("tag_follows_tag_idx").on(t.tag)],
);

/** A suspended or banned member's appeal, reviewed by staff. */
export const appeals = pgTable(
  "appeals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    body: text("body").notNull(),
    status: reviewStatusEnum("status").notNull().default("pending"),
    response: text("response"),
    reviewedById: uuid("reviewed_by_id"),
    reviewedAt: ts("reviewed_at"),
    createdAt: createdAt(),
  },
  (t) => [index("appeals_status_idx").on(t.status, t.createdAt)],
);

// ---------------------------------------------------------------- builder agents (docs/agents.md)
const pct = (name: string) => numeric(name, { precision: 10, scale: 6, mode: "number" });

/**
 * One E2B sandbox and how many runs currently share it (at most two; docs/agents.md 7b). `closing` means its last
 * tenant has left but the provider has not yet confirmed it destroyed; the maintenance pass keeps retrying until it has.
 */
export const agentSandboxes = pgTable(
  "agent_sandboxes",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    provider: text("provider").notNull(),
    providerId: text("provider_id").notNull(),
    status: agentSandboxStatusEnum("status").notNull().default("active"),
    tenants: integer("tenants").notNull().default(0),
    /** True once the first tenant's CPU, memory and process limits were verified to be in effect (tenancy.ts). Only such a sandbox takes a second tenant. */
    limitsVerified: boolean("limits_verified").notNull().default(false),
    expiresAt: ts("expires_at").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("agent_sandboxes_status_idx").on(t.status, t.expiresAt)],
);

export type AgentRunOptions = {
  portfolio?: { format: "common_app" | "resume" | "science_fair"; entryIds: string[]; target: string | null };
  launchKit?: {
    repo: string;
    repoId?: number;
    branch: string;
    installationId: number;
    outputs: { readme: boolean; gif: boolean; cover: boolean; posts: boolean };
    /** Set once the default branch changed after this run read the repository and a new run on the new branch was queued in its place (the id of that run, or "pending" while it is being queued). */
    regeneratedAs?: string;
  };
  /** The member asked for this run to wait for off-peak hours, kept so a retry asks for the same. */
  offPeak?: boolean;
};

export const agentRuns = pgTable(
  "agent_runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    userId: uuid("user_id").notNull(),
    agent: agentKindEnum("agent").notNull(),
    /** The run this one continues or forks (an edit of a build, a remix of a project). */
    parentRunId: uuid("parent_run_id"),
    entryId: uuid("entry_id"),
    /** For a remix run: the project it copies, so its credit does not depend on the original's run still existing. */
    remixOfEntryId: uuid("remix_of_entry_id"),
    status: agentRunStatusEnum("status").notNull().default("queued"),
    title: text("title"),
    prompt: text("prompt").notNull(),
    plan: jsonb("plan").$type<{ summary?: string; steps: { id: string; title: string }[] }>(),
    sandboxRowId: uuid("sandbox_row_id"),
    /** Which of the two tenant slots of the shared sandbox this run uses; null when it has a sandbox to itself. */
    tenantSlot: integer("tenant_slot"),
    snapshotId: text("snapshot_id"),
    appSlug: text("app_slug"),
    liveUrl: text("live_url"),
    repoUrl: text("repo_url"),
    /** What a Launch Kit run was asked to make, and from which repository. Null for the other agents. */
    options: jsonb("options").$type<AgentRunOptions>(),
    /** The pull request a finished Launch Kit run opened with the member's go-ahead. */
    prUrl: text("pr_url"),
    stepCount: integer("step_count").notNull().default(0),
    /** Share of the whole OpenCode Go pool this run used, in percent (a member's month is 2.25 of these). */
    usagePct: pct("usage_pct").notNull().default(0),
    /** What the member was told it would use, as a range in percent of their own month. */
    estimateLowPct: pct("estimate_low_pct"),
    estimateHighPct: pct("estimate_high_pct"),
    tokensIn: bigint("tokens_in", { mode: "number" }).notNull().default(0),
    tokensOut: bigint("tokens_out", { mode: "number" }).notNull().default(0),
    tokensCacheRead: bigint("tokens_cache_read", { mode: "number" }).notNull().default(0),
    tokensCacheWrite: bigint("tokens_cache_write", { mode: "number" }).notNull().default(0),
    /** Created during DeepSeek's peak hours, when a build costs about twice as much. */
    peak: boolean("peak").notNull().default(false),
    /** For a queued run that waits for off-peak hours; the dispatcher does not start it before then. */
    scheduledFor: ts("scheduled_for"),
    /** Set, under the owner's lock, when the member deleted this build and the deletion has not finished: nothing may start from, change or remix it, and it is hidden from lists. */
    deletingAt: ts("deleting_at"),
    error: text("error"),
    queuedAt: ts("queued_at").notNull().defaultNow(),
    startedAt: ts("started_at"),
    finishedAt: ts("finished_at"),
    createdAt: createdAt(),
  },
  (t) => [
    index("agent_runs_user_idx").on(t.userId, t.createdAt.desc()),
    index("agent_runs_status_idx").on(t.status, t.scheduledFor, t.queuedAt),
    index("agent_runs_sandbox_idx").on(t.sandboxRowId),
    index("agent_runs_entry_idx").on(t.entryId),
  ],
);

/**
 * The ownership record of a member app's address (lib/agents/app-slug.ts, lib/agents/app-slugs.ts). `slug` is unique across
 * all members, so the primary key is also what makes a claim race-safe. The deploy token for an address is only minted while
 * this row names the run's owner and is not released, so the name alone grants nothing. A freed address keeps its row with
 * `releasedAt` set and no owner (`userId` and `runId` cleared, so nothing links it to a person), and is held for
 * SLUG_HOLD_DAYS from then before another member can claim it. Launch Kit's `lk-` artifact slugs have no row. No foreign keys, like
 * the rest of the schema.
 */
export const appSlugs = pgTable(
  "app_slugs",
  {
    slug: text("slug").primaryKey(),
    userId: uuid("user_id"),
    /** The run that holds the address now: the build that made the app, or its newest retry. */
    runId: uuid("run_id"),
    releasedAt: ts("released_at"),
    createdAt: createdAt(),
  },
  (t) => [index("app_slugs_user_idx").on(t.userId), index("app_slugs_released_idx").on(t.releasedAt)],
);

/**
 * One row per project that was remixed from another project's app: `entryId` is the remix, `parentEntryId` what it came from,
 * `runId` the remix run, `depth` how many remixes deep (1 for a remix of an original). No foreign keys, like the rest of the
 * schema: a deleted parent keeps its rows, and the page says the original is no longer available.
 */
export const remixes = pgTable(
  "remixes",
  {
    entryId: uuid("entry_id").primaryKey(),
    parentEntryId: uuid("parent_entry_id").notNull(),
    runId: uuid("run_id"),
    depth: integer("depth").notNull(),
    createdAt: createdAt(),
  },
  (t) => [index("remixes_parent_idx").on(t.parentEntryId, t.createdAt)],
);

/**
 * A Build Weekend: a theme, a window to build in, and a window after it to vote with the Signal (docs/agents.md section 0).
 * Its phase comes from the three times, never from a stored status. `rewardedAt` makes handing out the winners' extra usage
 * happen once.
 */
export const buildWeekends = pgTable(
  "build_weekends",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    theme: text("theme").notNull(),
    brief: text("brief").notNull(),
    startsAt: ts("starts_at").notNull(),
    endsAt: ts("ends_at").notNull(),
    votingEndsAt: ts("voting_ends_at").notNull(),
    rewardedAt: ts("rewarded_at"),
    createdBy: uuid("created_by"),
    createdAt: createdAt(),
  },
  (t) => [index("build_weekends_starts_idx").on(t.startsAt)],
);

/** A team room in a weekend: up to four members who share one entry. */
export const weekendRooms = pgTable(
  "weekend_rooms",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    weekendId: uuid("weekend_id").notNull(),
    name: text("name").notNull(),
    createdBy: uuid("created_by"),
    createdAt: createdAt(),
  },
  (t) => [index("weekend_rooms_weekend_idx").on(t.weekendId)],
);

/** A member's place in a weekend: alone (no room) or in a room. One place per member per weekend. */
export const weekendMembers = pgTable(
  "weekend_members",
  {
    weekendId: uuid("weekend_id").notNull(),
    userId: uuid("user_id").notNull(),
    roomId: uuid("room_id"),
    joinedAt: ts("joined_at").notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.weekendId, t.userId] }), index("weekend_members_room_idx").on(t.roomId), index("weekend_members_user_idx").on(t.userId)],
);

/** The project a member or a room entered. A member alone enters one, and so does a room. */
export const weekendEntries = pgTable(
  "weekend_entries",
  {
    entryId: uuid("entry_id").primaryKey(),
    weekendId: uuid("weekend_id").notNull(),
    userId: uuid("user_id").notNull(),
    roomId: uuid("room_id"),
    createdAt: createdAt(),
  },
  (t) => [
    index("weekend_entries_weekend_idx").on(t.weekendId),
    uniqueIndex("weekend_entries_room_idx").on(t.weekendId, t.roomId).where(sql`${t.roomId} is not null`),
    uniqueIndex("weekend_entries_solo_idx").on(t.weekendId, t.userId).where(sql`${t.roomId} is null`),
  ],
);

/** The top entries of a closed weekend and the extra usage each member of the team got, in percent of the whole pool. */
export const weekendAwards = pgTable(
  "weekend_awards",
  {
    weekendId: uuid("weekend_id").notNull(),
    rank: integer("rank").notNull(),
    entryId: uuid("entry_id").notNull(),
    signals: integer("signals").notNull(),
    bonusPct: pct("bonus_pct").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.weekendId, t.rank] })],
);

/**
 * Extra usage handed out of the reserve in one month (yyyy-mm in UTC), in percent of the whole pool. It holds no member's
 * id and is never erased with an account, so deleting a winner cannot make spent reserve available again.
 */
export const reserveGrants = pgTable("reserve_grants", {
  period: text("period").primaryKey(),
  grantedPct: pct("granted_pct").notNull().default(0),
});

/**
 * A member's connection to the PN GitHub App: the installation they made on their own account. Only the id and the account
 * name are stored; installation tokens are made on demand and never kept.
 */
export const githubInstallations = pgTable(
  "github_installations",
  {
    userId: uuid("user_id").primaryKey(),
    installationId: bigint("installation_id", { mode: "number" }).notNull(),
    accountLogin: text("account_login").notNull(),
    createdAt: createdAt(),
  },
  (t) => [uniqueIndex("github_installations_installation_idx").on(t.installationId)],
);

/**
 * Installations awaiting removal after a disconnect, a replacement, an account purge or a refused callback.
 * The queue holds only the installation ID and time. Any linked connection is unusable until GitHub confirms removal,
 * then the connection and queue row are deleted together (lib/github/revocations.ts).
 */
export const githubRevocations = pgTable("github_revocations", {
  installationId: bigint("installation_id", { mode: "number" }).primaryKey(),
  createdAt: createdAt(),
});

export const agentEvents = pgTable(
  "agent_events",
  {
    runId: uuid("run_id").notNull(),
    seq: integer("seq").notNull(),
    kind: text("kind").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.seq] })],
);

/** Delivery ids of the event batches already stored, so a batch the runner sends again after a lost answer is stored once. */
export const agentEventBatches = pgTable(
  "agent_event_batches",
  {
    runId: uuid("run_id").notNull(),
    batchId: text("batch_id").notNull(),
    /** The delivery attempt that stored the batch, so that attempt can recover its own claim after a lost answer. */
    claim: text("claim"),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.batchId] })],
);

/** One row per model call: the audit trail and the calibration data for estimates. */
export const agentRequests = pgTable(
  "agent_requests",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    runId: uuid("run_id").notNull(),
    /** Chosen by the LLM proxy for one model call and kept across its report retries; a second report with the same id is ignored. */
    callId: text("call_id").notNull(),
    userId: uuid("user_id").notNull(),
    model: text("model").notNull(),
    role: text("role").notNull(),
    /** Go's own allowance for the call. Zero, with `unreported` set, when Go sent none: nothing is debited then. */
    usagePct: pct("usage_pct").notNull(),
    /** True when Go sent no allowance for the call (an upstream failure or a response without usage). */
    unreported: boolean("unreported").notNull().default(false),
    /** HTTP status the provider answered with, or 502 when it could not be reached. */
    status: integer("status"),
    tokensIn: integer("tokens_in").notNull().default(0),
    tokensOut: integer("tokens_out").notNull().default(0),
    tokensCacheRead: integer("tokens_cache_read").notNull().default(0),
    tokensCacheWrite: integer("tokens_cache_write").notNull().default(0),
    latencyMs: integer("latency_ms"),
    /** The kind of run the call belonged to, kept here so the usage breakdown survives deleting the run. Null on calls recorded before this column. */
    agent: text("agent"),
    createdAt: createdAt(),
  },
  (t) => [
    uniqueIndex("agent_requests_call_idx").on(t.runId, t.callId),
    index("agent_requests_run_idx").on(t.runId),
    index("agent_requests_user_idx").on(t.userId, t.createdAt),
    index("agent_requests_created_idx").on(t.createdAt),
  ],
);

/**
 * One row per model call the LLM proxy was allowed to make, from the authorize answer until the call's usage report is stored
 * (or it ages out, AUTHORIZATION_RETENTION_DAYS). It does two jobs: calls in flight bound how much a member can overspend near a
 * cap, and it keeps the run's owner and kind so a report that arrives after the build was deleted is still charged to the right
 * member. Nothing else about the run is kept. No foreign keys, like the rest of the schema.
 */
export const agentAuthorizations = pgTable(
  "agent_authorizations",
  {
    runId: uuid("run_id").notNull(),
    callId: text("call_id").notNull(),
    userId: uuid("user_id").notNull(),
    agent: text("agent").notNull(),
    createdAt: createdAt(),
  },
  (t) => [primaryKey({ columns: [t.runId, t.callId] }), index("agent_authorizations_user_idx").on(t.userId, t.createdAt), index("agent_authorizations_created_idx").on(t.createdAt)],
);

/** A member's monthly allowance in percent of the pool. `period` is yyyy-mm in UTC. */
export const usageLedger = pgTable(
  "usage_ledger",
  {
    userId: uuid("user_id").notNull(),
    period: text("period").notNull(),
    grantedPct: pct("granted_pct").notNull(),
    usedPct: pct("used_pct").notNull().default(0),
    bonusPct: pct("bonus_pct").notNull().default(0),
  },
  (t) => [primaryKey({ columns: [t.userId, t.period] })],
);

export type User = typeof users.$inferSelect;
export type AgentRun = typeof agentRuns.$inferSelect;
export type BuildWeekend = typeof buildWeekends.$inferSelect;
export type Remix = typeof remixes.$inferSelect;
export type GithubInstallation = typeof githubInstallations.$inferSelect;
export type Invite = typeof invites.$inferSelect;
export type Entry = typeof entries.$inferSelect;
export type Comment = typeof comments.$inferSelect;
export type Space = typeof spaces.$inferSelect;
export type Upload = typeof uploads.$inferSelect;
export type Verification = typeof verifications.$inferSelect;
export type Notification = typeof notifications.$inferSelect;
export type Collection = typeof collections.$inferSelect;
export type Appeal = typeof appeals.$inferSelect;
