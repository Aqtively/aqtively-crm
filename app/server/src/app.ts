import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import cookie from '@fastify/cookie';
import fastifyStatic from '@fastify/static';
import { z } from 'zod';
import { config } from './config.js';
import { pool, withTenant, type Db } from './db.js';
import { DomainError } from './errors.js';
import {
  SESSION_COOKIE, createSession, deleteSession, getUserBySession, hashPassword, hashToken, verifyPassword,
  type SessionUser,
} from './auth.js';
import { loginSchema, localeSchema, manualLeadSchema, leadInputSchema, noteSchema, brandingSchema, passwordChangeSchema, chatStartSchema, chatMessageSchema, inboxReplySchema, callLogSchema, aiAssistantSchema, aiCoachSchema, aiScoreSchema, coachScenarioGenSchema, coachScenarioSaveSchema, coachLineSchema, coachPlanSchema, inboxSuggestSchema, mediaVoiceCloneSchema, mediaVoiceImportSchema, mediaSpeechSchema, mediaWorkerClaimSchema, mediaWorkerCompleteSchema, mediaWorkerFailSchema, mediaAvatarSchema, mediaPhotoAvatarSchema, mediaProjectSchema, mediaProjectUpdateSchema, mediaScriptAssistSchema, kbDocumentSchema,   aiStudySchema, aiLiveSchema, aiCaseSchema, voiceEventSchema, voiceAvailabilitySchema, voiceBookSchema,
  dialerQueueSchema, dialerPauseSchema, dialerClaimSchema, dialerCompleteSchema,
  contactUpdateSchema, leadEmailSchema, emailSettingsSchema, emailMailboxSchema, emailMailboxUpdateSchema, emailCampaignSchema,
  emailWorkerClaimSchema, emailWorkerCompleteSchema, emailEventSchema, importLeadsSchema,
  leadUpdateSchema, referralCreateSchema, messageCampaignSchema, messageWorkerClaimSchema, messageWorkerCompleteSchema,
  leadIdsSchema, leadLanguageBulkSchema, scriptCreateSchema, scriptRenameSchema, leadScriptsSetSchema, carrierSchema, qualifyAnswersSchema, chosenCarrierSchema, dialPhoneSchema, dialCallSchema,
  teamCreateSchema, teamUpdateSchema, calendarEventCreateSchema, calendarEventUpdateSchema,
  coachTaskCreateSchema, coachTaskUpdateSchema, coachGateSchema,
  jdiSettingsSchema, jdiSendSchema, jdiAudioUploadSchema, jdiTtsSchema, jdiSendActionSchema } from './schemas.js';
import {
  actOnJdiSend, createJdiSends, generateJdiTts, getJdiStatus, processDueJdiSends, syncJdiMissedTriggers,
  updateJdiSettings, uploadJdiAudio,
} from './jdi.js';
import { createScript, deleteScript, listScripts, renameScript, setLeadScripts } from './scripts.js';
import { bridgeTwiml, getDialSettings, setDialPhone, startBridgeCall } from './bridgeDial.js';
import {
  createCarrier, deleteCarrier, listCarriers, matchForTenant, saveQualification, searchMedications, setChosenCarrier, updateCarrier,
} from './carrierMatch.js';
import {
  addBusinessAdvisor, addBusinessCoverage, addBusinessPerson, createBusiness, deleteBusiness, deleteBusinessAdvisor, deleteBusinessCoverage,
  deleteBusinessPerson, getBusinessDetail, listBusinesses, updateBusiness, updateBusinessAdvisor, updateBusinessCoverage, updateBusinessPerson,
} from './business.js';
import {
  businessSchema, businessPersonSchema, businessAdvisorSchema, businessCoverageSchema,
  assessmentSchema, businessAssessmentIntakeSchema,
  businessMatchSchema, businessMatchCarrierSchema, businessMatchRequirementUpdateSchema, businessMatchRequirementCreateSchema,
  businessDocumentSchema, businessCoachSchema,
} from './schemas.js';
import { addBusinessDocument, deleteBusinessDocument, getBusinessDocumentData } from './businessDocuments.js';
import { getBusinessCaseFile } from './businessCaseFile.js';
import { saveAssessment } from './businessAssessment.js';
import {
  addBusinessMatchRequirement, chooseBusinessMatchCarrier, deleteBusinessMatch, saveBusinessMatch, updateBusinessMatchRequirement,
} from './businessMatch.js';
import { ingestBusinessAssessment } from './businessIntake.js';
import { prepareLeadImport, runLeadImportBatch, IMPORT_BATCH_SIZE, type ImportRowOutcome } from './leadImport.js';
import {
  addNote, bulkUpdateLeadLanguage, createLead, createReferral, getDashboard, getLeadDetail, listLeads, softDeleteLeads, updateLead,
} from './leads.js';
import {
  claimMessageJob, completeMessageJob, createMessageCampaign, getMessageStatus, messageWorkerAuthorized,
} from './messages.js';
import { getBranding, updateBranding } from './branding.js';
import { getLeadBookings, ingestBooking, listBookings } from './bookings.js';
import { createLeadEvent, deleteLeadEvent, listCalendarEvents, updateLeadEvent } from './calendarEvents.js';
import {
  acknowledgeAppointmentAlert, listAppointmentAlertPopups, listMissedAppointments, listRecentAppointmentAlerts, processDueAppointmentAlerts,
} from './appointments.js';
import { agentReply, getConversation, listConversations, startChat, visitorMessages, visitorSend } from './inbox.js';
import { callHistory, callList, logCall } from './calls.js';
import { getReports } from './reports.js';
import {
  aiStatus, assistantAsk, assertCertificateGate, businessCoachBrief, caseReview, coachGateForLead, coachGateStatus, coachGenerateScenario, coachLineFeedback, coachPlan, coachProgress, coachReply, coachScorecards, coachSessionDetail, coachTeam, coachTeamMember, createCoachTask, deleteCoachScenario, deleteCoachTask,
  latestBusinessBrief, latestCoachPlan, listCoachCertifications, listCoachScenarios, listCoachTasks, liveSuggest, saveCoachScenario, scoreCall, setCoachGate, studioScript, studyAnswer, suggestReply, updateCoachTask,
} from './ai.js';
import { addDocument, deleteDocument, listDocuments } from './knowledge.js';
import {
  claimJob, completeJob, createAvatarVideoJob, createPhotoAvatar, createProject, createSpeechJob, createVoiceClone, deleteProject,
  failJob, getJob, getJobAudio, getMediaCatalog, importVoice, listJobs, listProjects, listVoices, mediaStatus, processCloudMediaJobs,
  updateProject, workerAuthorized,
} from './media.js';
import { STAGES, PRODUCTS, US_STATES, CONSENT_CHANNELS, CONSENT_PURPOSES } from './constants.js';
import { ingestVoiceEvent, listVoiceCalls, voiceAuthorized, voiceAvailability, voiceBook, voiceStatus } from './voice.js';
import {
  cancelDialerJob, claimDialerJob, completeDialerJob, dialerStatus, listDialerJobs, queueDialerJobs, setDialerPaused,
} from './dialer.js';
import { updateLeadContact } from './contacts.js';
import {
  flushPushOutbox, getPushSettings, removePushSubscription, savePushSubscription, sendTestPush, updatePushPreferences,
} from './push.js';
import { pushSubscribeSchema, pushUnsubscribeSchema, pushPreferencesSchema } from './schemas.js';
import {
  addEmailMailbox, cancelEmailCampaign, claimEmailJob, completeEmailJob, createEmailCampaign, deleteEmailMailbox,
  emailWorkerAuthorized, getEmailOverview, getEmailSettings, listEmailCampaigns, listEmailMailboxes, recordEmailEvent,
  sendLeadEmail, unsubscribeByToken, updateEmailMailbox, updateEmailSettings,
} from './email.js';
import {
  automationUpdateSchema, listAutomations, listFollowupDue, listLeadTasks, listRuns, previewReactivation,
  reactivationPreviewSchema, reactivationSendSchema, runAutomationNow, runScheduledAutomations, sendReactivation,
  sendWeeklyDigest, updateAutomation, updateLeadTaskStatus,
} from './automations.js';
import {
  applyStripePaid, cancelPayment, claimSocialPost, completeSocialPost, createLandingPage, createPaymentRequest, createReportSchedule,
  createReviewRequest, createSocialPost, createStripeCheckoutSession, createWorkflow, deleteLandingPage, deletePaymentRequest,
  deleteReportSchedule, deleteReviewRequest, deleteSocialPost, deleteWorkflow, draftSocialPosts, draftWorkflow,
  fetchStripeSessionPaid, getGrowthOverview, getPaymentRequest, getPaymentRequestByToken, getPublicLandingPage,
  getPublicPayment, getPublicReview, growthSettingsSchema, landingPageSchema, landingPageUpdateSchema,
  landingSubmitSchema, listInquiries, markPaymentPaid, missedCallSchema, paymentCreateSchema,
  getGrowthSettings, processDueReviewRequests, processDueSocialPosts, publishSocialPostFlow, receptionistAnswerFlow, receptionistChatSchema, recordMissedCall,
  renderLandingHtml, renderPaymentHtml, reportScheduleSchema, reportScheduleUpdateInputSchema, reviewCreateSchema,
  reviewPageHtml, reviewSubmitSchema, reviewUpdateRequestSchema, runDueReportSchedules, runDueWorkflowEnrollments,
  runEnabledWorkflows, runWorkflowNow, saveStripeCheckout, sendReportSchedule, sendReviewRequest, socialDraftSchema,
  socialPostSchema, socialPostUpdateSchema, socialStatus, socialWorkerAuthorized, submitLandingPage, submitReview,
  suggestReviewReplyFlow, updateGrowthSettings, updateInquiry, updateLandingPage, updateReportSchedule, updateReviewRequest,
  updateSocialPost, updateWorkflow, workflowDraftSchema, workflowSaveSchema, workflowUpdateInputSchema,
} from './growth.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Deliver queued phone alerts soon after a lead or message arrives. Never blocks the request.
function kickPushOutbox(): void {
  void flushPushOutbox().catch(() => {});
}

// Simple in-memory login throttle. Good enough for one server and one owner.
const loginAttempts = new Map<string, { count: number; resetAt: number }>();
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const LOGIN_MAX = 8;

function throttleLogin(key: string): boolean {
  const now = Date.now();
  const entry = loginAttempts.get(key);
  if (!entry || entry.resetAt < now) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    return true;
  }
  entry.count += 1;
  return entry.count <= LOGIN_MAX;
}

function clearLoginAttempts(key: string): void {
  loginAttempts.delete(key);
}

// Public chat endpoints: simple in-memory limit per IP to stop spam floods.
const chatHits = new Map<string, { count: number; resetAt: number }>();
function chatAllowed(ip: string): boolean {
  const now = Date.now();
  const entry = chatHits.get(ip);
  if (!entry || entry.resetAt < now) {
    chatHits.set(ip, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  entry.count += 1;
  return entry.count <= 60;
}

// Authenticated AI routes: limit calls per user to keep API cost controlled.
const aiHits = new Map<string, { count: number; resetAt: number }>();
function aiAllowed(userId: string): boolean {
  const now = Date.now();
  const entry = aiHits.get(userId);
  if (!entry || entry.resetAt < now) {
    aiHits.set(userId, { count: 1, resetAt: now + 60_000 });
    return true;
  }
  entry.count += 1;
  return entry.count <= 30;
}

function setChatCors(reply: FastifyReply): void {
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'content-type, x-chat-token');
  reply.header('Access-Control-Max-Age', '600');
}

// Public website intake for the Business Protection assessment (x-api-key header).
function setAssessmentCors(reply: FastifyReply): void {
  reply.header('Access-Control-Allow-Origin', '*');
  reply.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
  reply.header('Access-Control-Allow-Headers', 'content-type, x-api-key, idempotency-key');
  reply.header('Access-Control-Max-Age', '600');
}

function cookieOptions(req: FastifyRequest) {
  // Preview runs inside an HTTPS iframe, so cross-site cookies need SameSite=None there.
  const secure = req.protocol === 'https';
  return {
    httpOnly: true,
    sameSite: secure ? ('none' as const) : ('lax' as const),
    secure,
    path: '/',
    maxAge: 30 * 24 * 60 * 60,
  };
}

async function currentUser(req: FastifyRequest): Promise<SessionUser | null> {
  const token = req.cookies?.[SESSION_COOKIE];
  if (!token) return null;
  return withTenant(config.tenantId, (c) => getUserBySession(c, hashToken(token), config.tenantId));
}

async function requireUser(req: FastifyRequest, reply: FastifyReply): Promise<SessionUser | null> {
  const user = await currentUser(req);
  if (!user) {
    reply.code(401).send({ error: 'unauthorized' });
    return null;
  }
  return user;
}

function isAdminRole(role: string): boolean {
  return role === 'owner' || role === 'admin';
}

function canDeleteOneLead(user: SessionUser): boolean {
  return isAdminRole(user.role) || Boolean(user.can_delete_leads);
}

function publicUser(user: { id: string; email: string; full_name: string; role: string; locale: string; can_delete_leads?: number | boolean }) {
  return {
    id: user.id,
    email: user.email,
    full_name: user.full_name,
    role: user.role,
    locale: user.locale,
    can_delete_leads: Boolean(user.can_delete_leads),
  };
}

async function requireAdmin(req: FastifyRequest, reply: FastifyReply): Promise<SessionUser | null> {
  const user = await requireUser(req, reply);
  if (!user) return null;
  if (!isAdminRole(user.role)) {
    reply.code(403).send({ error: 'forbidden' });
    return null;
  }
  return user;
}

/** Resolve an active API key to its lead source. Works for any ingest or booking key. */
async function findApiKey(client: Db, apiKey: string, tenantId: string): Promise<{ source_key: string } | null> {
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const keyRow = await client.query(
    `select ls.source_key
       from api_keys k join lead_sources ls on ls.id = k.lead_source_id
      where k.key_hash = $1 and k.revoked_at is null and k.tenant_id = $2 and ls.tenant_id = $2 limit 1`,
    [keyHash, tenantId],
  );
  return (keyRow.rows[0] as { source_key: string } | undefined) ?? null;
}

export async function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({
    logger: process.env.NODE_ENV === 'test' ? false : { level: process.env.LOG_LEVEL ?? 'warn' },
    trustProxy: true,
    bodyLimit: 1024 * 1024,
  });

  await app.register(cookie);
  // Unsubscribe forms and one-click List-Unsubscribe POSTs use urlencoded bodies.
  app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => done(null, body));

  app.addHook('onSend', async (_req, reply) => {
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('Referrer-Policy', 'strict-origin-when-cross-origin');
  });

  // ---------- health and meta ----------
  app.get('/api/health', async () => {
    await pool.query('select 1');
    return { ok: true };
  });

  app.get('/api/meta', async () => ({
    states: US_STATES,
    stages: STAGES,
    products: PRODUCTS,
    consent_channels: CONSENT_CHANNELS,
    consent_purposes: CONSENT_PURPOSES,
  }));

  // ---------- public branding (login page) ----------
  app.get('/api/branding', async (_req, reply) => {
    reply.header('Cache-Control', 'no-cache');
    return withTenant(config.tenantId, (c) => getBranding(c, config.tenantId));
  });

  // ---------- auth ----------
  app.post('/api/auth/login', async (req, reply) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const emailNorm = parsed.data.email.toLowerCase();
    const throttleKey = `${req.ip}|${emailNorm}`;
    if (!throttleLogin(throttleKey)) {
      return reply.code(429).send({ error: 'too_many_attempts' });
    }

    const result = await withTenant(config.tenantId, async (client) => {
      const { rows } = await client.query(
        `select id, email, full_name, role, locale, can_delete_leads, password_hash
           from users where email_normalized = $1 and is_active = 1 and tenant_id = $2 limit 1`,
        [emailNorm, config.tenantId],
      );
      const user = rows[0];
      if (!user) return null;
      const ok = await verifyPassword(parsed.data.password, user.password_hash);
      if (!ok) return null;
      const session = await createSession(client, config.tenantId, user.id, {
        ip: req.ip,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
      return {
        user: publicUser(user as { id: string; email: string; full_name: string; role: string; locale: string; can_delete_leads?: number | boolean }),
        ...session,
      };
    });

    if (!result) return reply.code(401).send({ error: 'invalid_credentials' });
    clearLoginAttempts(throttleKey);
    reply.setCookie(SESSION_COOKIE, result.token, cookieOptions(req));
    return { user: result.user };
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) {
      await withTenant(config.tenantId, (c) => deleteSession(c, hashToken(token), config.tenantId));
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    return {
      user: publicUser(user),
    };
  });

  // ---------- Phase 17: team and agents (owners and admins only) ----------
  const teamMember = (row: Record<string, unknown>) => ({
    id: row.id as string,
    email: row.email as string,
    full_name: row.full_name as string,
    role: row.role as string,
    is_active: Boolean(row.is_active),
    can_delete_leads: Boolean(row.can_delete_leads),
    created_at: row.created_at as string,
  });

  app.get('/api/team', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, async (c) => {
      const { rows } = await c.query(
        `select id, email, full_name, role, is_active, can_delete_leads, created_at
           from users where tenant_id = $1
          order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at asc`,
        [config.tenantId],
      );
      return { team: rows.map(teamMember) };
    });
  });

  app.post('/api/team', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = teamCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const emailNorm = parsed.data.email.toLowerCase();
    try {
      const created = await withTenant(config.tenantId, async (c) => {
        const exists = await c.query('select id from users where tenant_id = $1 and email_normalized = $2 limit 1', [config.tenantId, emailNorm]);
        if (exists.rows.length > 0) return null;
        const id = crypto.randomUUID();
        const hash = await hashPassword(parsed.data.password);
        const canDelete = parsed.data.role === 'agent' && parsed.data.can_delete_leads ? 1 : 0;
        await c.query(
          `insert into users (id, tenant_id, email, email_normalized, password_hash, full_name, role, can_delete_leads)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, config.tenantId, parsed.data.email, emailNorm, hash, parsed.data.full_name, parsed.data.role, canDelete],
        );
        await c.query(
          `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
           values ($1, 'user', $2, 'user.created', 'user', $3, $4, $5)`,
          [config.tenantId, user.id, id, JSON.stringify({ email: parsed.data.email, role: parsed.data.role, can_delete_leads: Boolean(canDelete) }), req.ip ?? null],
        );
        const row = await c.query('select id, email, full_name, role, is_active, can_delete_leads, created_at from users where id = $1', [id]);
        return teamMember(row.rows[0] as Record<string, unknown>);
      });
      if (!created) return reply.code(409).send({ error: 'email_in_use' });
      return reply.code(201).send({ member: created });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.patch('/api/team/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = teamUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    if (parsed.data.can_delete_leads === undefined && parsed.data.is_active === undefined) {
      return reply.code(422).send({ error: 'validation_error' });
    }
    const result = await withTenant(config.tenantId, async (c) => {
      const cur = await c.query('select id, role, can_delete_leads, is_active from users where id = $1 and tenant_id = $2 limit 1', [id, config.tenantId]);
      const target = cur.rows[0] as { id: string; role: string; can_delete_leads: number; is_active: number } | undefined;
      if (!target) return { status: 404, error: 'not_found' } as const;
      if (target.role === 'owner') return { status: 403, error: 'forbidden' } as const;
      if (parsed.data.is_active === false && target.id === user.id) return { status: 422, error: 'cannot_disable_self' } as const;
      const nextCanDelete = parsed.data.can_delete_leads === undefined ? target.can_delete_leads : parsed.data.can_delete_leads ? 1 : 0;
      const nextActive = parsed.data.is_active === undefined ? target.is_active : parsed.data.is_active ? 1 : 0;
      await c.query(
        'update users set can_delete_leads = $1, is_active = $2, updated_at = $3 where id = $4 and tenant_id = $5',
        [nextCanDelete, nextActive, new Date().toISOString(), id, config.tenantId],
      );
      await c.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
         values ($1, 'user', $2, 'user.updated', 'user', $3, $4, $5, $6)`,
        [
          config.tenantId, user.id, id,
          JSON.stringify({ can_delete_leads: Boolean(target.can_delete_leads), is_active: Boolean(target.is_active) }),
          JSON.stringify({ can_delete_leads: Boolean(nextCanDelete), is_active: Boolean(nextActive) }),
          req.ip ?? null,
        ],
      );
      const row = await c.query('select id, email, full_name, role, is_active, can_delete_leads, created_at from users where id = $1', [id]);
      return { status: 200, member: teamMember(row.rows[0] as Record<string, unknown>) } as const;
    });
    if (result.status !== 200) return reply.code(result.status).send({ error: result.error });
    return { member: result.member };
  });

  app.patch('/api/auth/locale', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = localeSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    await withTenant(config.tenantId, (c) =>
      c.query('update users set locale = $1 where id = $2 and tenant_id = $3', [parsed.data.locale, user.id, config.tenantId]),
    );
    return { ok: true, locale: parsed.data.locale };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = passwordChangeSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const changed = await withTenant(config.tenantId, async (client) => {
      const { rows } = await client.query(
        'select password_hash from users where id = $1 and tenant_id = $2',
        [user.id, config.tenantId],
      );
      if (!rows[0]) return false;
      if (!(await verifyPassword(parsed.data.current_password, rows[0].password_hash))) return false;
      await client.query('update users set password_hash = $1 where id = $2 and tenant_id = $3', [
        await hashPassword(parsed.data.new_password),
        user.id,
        config.tenantId,
      ]);
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, ip)
         values ($1, 'user', $2, 'user.password_changed', 'user', $2, $3)`,
        [config.tenantId, user.id, req.ip],
      );
      return true;
    });
    if (!changed) return reply.code(400).send({ error: 'invalid_current_password' });
    return { ok: true };
  });

  // ---------- universal lead ingest ----------
  app.post('/api/v1/ingest/leads', async (req, reply) => {
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey !== 'string' || apiKey.length < 10) {
      return reply.code(401).send({ error: 'invalid_api_key' });
    }
    const parsed = leadInputSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({
        error: parsed.error.issues[0]?.message ?? 'validation_error',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }

    const idemHeader = req.headers['idempotency-key'];
    const idempotencyKey = typeof idemHeader === 'string' && idemHeader.trim() ? idemHeader.trim().slice(0, 200) : null;

    const result = await withTenant(config.tenantId, async (client) => {
      const keyRow = await findApiKey(client, apiKey, config.tenantId);
      if (!keyRow) return { authError: true as const };

      const owner = await client.query(
        "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
        [config.tenantId],
      );
      const r = await createLead(client, config.tenantId, parsed.data, {
        sourceKey: keyRow.source_key,
        assignedUserId: owner.rows[0]?.id ?? null,
        idempotencyKey,
        actorType: 'api',
        ip: req.ip,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
      return { ...r, authError: false as const };
    });

    if (result.authError) return reply.code(401).send({ error: 'invalid_api_key' });
    if (result.created) kickPushOutbox();
    return reply.code(result.idempotent ? 200 : 201).send({
      lead_id: result.leadId,
      person_id: result.personId,
      score: result.score,
      created: result.created,
      idempotent: result.idempotent,
      possible_duplicate: result.possibleDuplicate,
      do_not_contact: result.doNotContact,
    });
  });

  // ---------- Business Protection assessment intake from a website (Prospectier) ----------
  app.options('/api/v1/ingest/business-assessment', async (_req, reply) => {
    setAssessmentCors(reply);
    return reply.code(204).send();
  });

  app.post('/api/v1/ingest/business-assessment', async (req, reply) => {
    setAssessmentCors(reply);
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey !== 'string' || apiKey.length < 10) {
      return reply.code(401).send({ error: 'invalid_api_key' });
    }
    const parsed = businessAssessmentIntakeSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({
        error: 'validation_error',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const idemHeader = req.headers['idempotency-key'];
    const idempotencyKey = typeof idemHeader === 'string' && idemHeader.trim() ? idemHeader.trim().slice(0, 200) : null;
    try {
      const result = await withTenant(config.tenantId, async (client) => {
        const keyRow = await findApiKey(client, apiKey, config.tenantId);
        if (!keyRow) return { authError: true as const };
        const owner = await client.query(
          "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
          [config.tenantId],
        );
        const r = await ingestBusinessAssessment(client, config.tenantId, parsed.data, {
          sourceKey: keyRow.source_key,
          assignedUserId: owner.rows[0]?.id ?? null,
          idempotencyKey,
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        });
        return { ...r, authError: false as const };
      });
      if (result.authError) return reply.code(401).send({ error: 'invalid_api_key' });
      if (result.leadCreated || result.businessCreated) kickPushOutbox();
      return reply.code(result.idempotent ? 200 : 201).send({
        lead_id: result.leadId,
        person_id: result.personId,
        business_id: result.businessId,
        readiness_score: result.readinessScore,
        readiness_band: result.readinessBand,
        lead_created: result.leadCreated,
        business_created: result.businessCreated,
        idempotent: result.idempotent,
        possible_duplicate: result.possibleDuplicate,
        do_not_contact: result.doNotContact,
      });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- universal calendar booking intake (any calendar tool, any key) ----------
  app.post('/api/v1/calendar/bookings', async (req, reply) => {
    const apiKey = req.headers['x-api-key'];
    if (typeof apiKey !== 'string' || apiKey.length < 10) {
      return reply.code(401).send({ error: 'invalid_api_key' });
    }
    const providerQuery = (req.query as { provider?: string }).provider;
    const providerHint = typeof providerQuery === 'string' && providerQuery.trim() ? providerQuery.trim() : null;
    try {
      const result = await withTenant(config.tenantId, async (client) => {
        const keyRow = await findApiKey(client, apiKey, config.tenantId);
        if (!keyRow) return { authError: true as const };
        const r = await ingestBooking(client, config.tenantId, req.body, {
          providerHint,
          actorType: 'api',
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        });
        return { ...r, authError: false as const };
      });
      if (result.authError) return reply.code(401).send({ error: 'invalid_api_key' });
      if (result.leadCreated) kickPushOutbox();
      return reply.code(result.idempotent ? 200 : 201).send({
        booking_id: result.bookingId,
        lead_id: result.leadId,
        person_id: result.personId,
        lead_created: result.leadCreated,
        idempotent: result.idempotent,
        provider: result.provider,
        status: result.status,
        start_time: result.startTime.toISOString(),
      });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 2: website chat widget (public, token based) ----------
  app.options('/api/v1/chat/*', async (_req, reply) => {
    setChatCors(reply);
    return reply.code(204).send();
  });

  app.get('/api/v1/chat/config', async (_req, reply) => {
    setChatCors(reply);
    const b = await withTenant(config.tenantId, (c) => getBranding(c, config.tenantId));
    return {
      brand_name: b.brand_name,
      color_primary: b.color_primary,
      color_accent: b.color_accent,
      powered_by: 'Aqtively CRM',
    };
  });

  app.post('/api/v1/chat/start', async (req, reply) => {
    setChatCors(reply);
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = chatStartSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) =>
        startChat(c, config.tenantId, parsed.data, {
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        }),
      );
      kickPushOutbox();
      return reply.code(201).send({ conversation_id: result.conversationId, token: result.token });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/v1/chat/messages', async (req, reply) => {
    setChatCors(reply);
    const token = req.headers['x-chat-token'];
    if (typeof token !== 'string') return reply.code(401).send({ error: 'unauthorized' });
    const after = (req.query as { after?: string }).after ?? null;
    try {
      return await withTenant(config.tenantId, (c) => visitorMessages(c, config.tenantId, token, after));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/v1/chat/messages', async (req, reply) => {
    setChatCors(reply);
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const token = req.headers['x-chat-token'];
    if (typeof token !== 'string') return reply.code(401).send({ error: 'unauthorized' });
    const parsed = chatMessageSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const message = await withTenant(config.tenantId, (c) => visitorSend(c, config.tenantId, token, parsed.data.body));
      kickPushOutbox();
      return reply.code(201).send({ message });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- authenticated CRM routes ----------
  app.get('/api/inbox/conversations', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const rows = await withTenant(config.tenantId, (c) => listConversations(c, config.tenantId));
    return { conversations: rows };
  });

  app.get('/api/inbox/conversations/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const result = await withTenant(config.tenantId, (c) => getConversation(c, config.tenantId, id));
    if (!result) return reply.code(404).send({ error: 'not_found' });
    return result;
  });

  app.post('/api/inbox/conversations/:id/messages', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = inboxReplySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const message = await withTenant(config.tenantId, (c) =>
        agentReply(c, config.tenantId, id, parsed.data.body, user.id, req.ip),
      );
      return reply.code(201).send({ message });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 2: preview call list and call log ----------
  app.get('/api/calls/list', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const leads = await withTenant(config.tenantId, (c) => callList(c, config.tenantId));
    return { leads };
  });

  app.get('/api/calls/history', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const calls = await withTenant(config.tenantId, (c) => callHistory(c, config.tenantId));
    return { calls };
  });

  app.post('/api/leads/:id/calls', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = callLogSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const call = await withTenant(config.tenantId, (c) =>
        logCall(c, config.tenantId, id, parsed.data, user.id, req.ip),
      );
      return reply.code(201).send({ call });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 5: AI voice agents (webhook and booking tools use a shared token, not a login) ----------
  const voiceHeaderToken = (req: FastifyRequest): string | null => {
    const header = req.headers['x-voice-token'];
    if (typeof header === 'string' && header.trim()) return header.trim();
    const auth = req.headers.authorization;
    if (typeof auth === 'string' && /^bearer\s+/i.test(auth)) return auth.replace(/^bearer\s+/i, '').trim() || null;
    return null;
  };
  const voiceGate = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!voiceStatus().webhook_configured) {
      reply.code(503).send({ error: 'voice_not_configured' });
      return false;
    }
    if (!voiceAuthorized(voiceHeaderToken(req))) {
      reply.code(401).send({ error: 'voice_unauthorized' });
      return false;
    }
    return true;
  };

  app.get('/api/voice/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return voiceStatus();
  });

  app.get('/api/voice/calls', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const calls = await withTenant(config.tenantId, (c) => listVoiceCalls(c, config.tenantId));
    return { calls };
  });

  app.post('/api/voice/events', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const parsed = voiceEventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => ingestVoiceEvent(c, config.tenantId, parsed.data, { ip: req.ip }));
      kickPushOutbox();
      return reply.code(result.duplicate ? 200 : 201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/voice/tools/availability', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const parsed = voiceAvailabilitySchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => voiceAvailability(c, config.tenantId, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/voice/tools/book', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const parsed = voiceBookSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) =>
        voiceBook(c, config.tenantId, parsed.data, {
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        }),
      );
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 5: outbound AI dialer (owner UI uses login; the phone agent uses the voice token) ----------
  app.get('/api/dialer/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => dialerStatus(c, config.tenantId));
  });

  app.get('/api/dialer/jobs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const jobs = await withTenant(config.tenantId, (c) => listDialerJobs(c, config.tenantId));
    return { jobs };
  });

  app.post('/api/dialer/queue', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!voiceStatus().webhook_configured) return reply.code(503).send({ error: 'voice_not_configured' });
    const parsed = dialerQueueSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => queueDialerJobs(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/dialer/jobs/:id/cancel', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => cancelDialerJob(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/dialer/pause', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!voiceStatus().webhook_configured) return reply.code(503).send({ error: 'voice_not_configured' });
    const parsed = dialerPauseSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const status = await withTenant(config.tenantId, (c) => setDialerPaused(c, config.tenantId, parsed.data, user.id, req.ip));
    return { status };
  });

  app.post('/api/dialer/claim', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const parsed = dialerClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(config.tenantId, (c) =>
      claimDialerJob(c, config.tenantId, parsed.data.worker_id || 'agent'),
    );
    return result;
  });

  app.post('/api/dialer/jobs/:id/complete', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = dialerCompleteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => completeDialerJob(c, config.tenantId, id, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Contact model (residential / business): edit from the lead detail ----------
  app.patch('/api/leads/:id/contact', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = contactUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => updateLeadContact(c, config.tenantId, id, parsed.data, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Email one lead from the lead record (queued through the same worker as email blasts).
  app.post('/api/leads/:id/emails', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = leadEmailSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => sendLeadEmail(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 7: self-hosted email warm-up and email blasts ----------
  app.get('/api/email/overview', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getEmailOverview(c, config.tenantId));
  });

  app.get('/api/email/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getEmailSettings(c, config.tenantId));
  });

  app.patch('/api/email/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = emailSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => updateEmailSettings(c, config.tenantId, parsed.data, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/email/mailboxes', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const mailboxes = await withTenant(config.tenantId, (c) => listEmailMailboxes(c, config.tenantId));
    return { mailboxes };
  });

  app.post('/api/email/mailboxes', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = emailMailboxSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const mailbox = await withTenant(config.tenantId, (c) => addEmailMailbox(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send({ mailbox });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.patch('/api/email/mailboxes/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = emailMailboxUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const mailbox = await withTenant(config.tenantId, (c) => updateEmailMailbox(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return { mailbox };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/api/email/mailboxes/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteEmailMailbox(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/email/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const campaigns = await withTenant(config.tenantId, (c) => listEmailCampaigns(c, config.tenantId));
    return { campaigns };
  });

  app.post('/api/email/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = emailCampaignSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => createEmailCampaign(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/email/campaigns/:id/cancel', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => cancelEmailCampaign(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Worker routes (x-email-token), no user login.
  const emailGate = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const header = req.headers['x-email-token'];
    const token = typeof header === 'string' && header.trim() ? header.trim() : null;
    if (!process.env.EMAIL_WORKER_TOKEN?.trim()) {
      reply.code(503).send({ error: 'email_not_configured' });
      return false;
    }
    if (!emailWorkerAuthorized(token)) {
      reply.code(401).send({ error: 'email_worker_unauthorized' });
      return false;
    }
    return true;
  };

  app.post('/api/email/worker/claim', async (req, reply) => {
    if (!emailGate(req, reply)) return;
    const parsed = emailWorkerClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(config.tenantId, (c) => claimEmailJob(c, config.tenantId, parsed.data.worker_id || 'worker'));
    return result;
  });

  app.post('/api/email/worker/jobs/:id/complete', async (req, reply) => {
    if (!emailGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = emailWorkerCompleteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => completeEmailJob(c, config.tenantId, id, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/email/events', async (req, reply) => {
    if (!emailGate(req, reply)) return;
    const parsed = emailEventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => recordEmailEvent(c, config.tenantId, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Public unsubscribe page (GET shows a button; POST unsubscribes; one-click POST also works).
  const unsubscribePage = (title: string, bodyText: string, token: string | null) =>
    `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title>` +
    `<style>body{font-family:system-ui,sans-serif;background:#f4f6fb;color:#111;display:flex;min-height:100vh;align-items:center;justify-content:center;margin:0}` +
    `.card{background:#fff;border-radius:12px;padding:28px 32px;max-width:420px;box-shadow:0 8px 30px rgba(0,0,0,.08);text-align:center}` +
    `button{background:#0f1e3d;color:#fff;border:0;border-radius:8px;padding:10px 18px;font-size:15px;cursor:pointer}</style></head>` +
    `<body><div class="card"><h2>${title}</h2><p>${bodyText}</p>` +
    (token ? `<form method="post" action="/api/email/unsubscribe/${encodeURIComponent(token)}"><button type="submit" name="List-Unsubscribe" value="One-Click">Unsubscribe</button></form>` : '') +
    `</div></body></html>`;

  // GET never unsubscribes (mail scanners prefetch links). It shows a confirmation button.
  app.get('/api/email/unsubscribe/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const exists = /^[0-9a-f]{48}$/i.test(token);
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html')
      .send(exists ? unsubscribePage('Unsubscribe', 'Click the button to stop receiving marketing email from us.', token) : unsubscribePage('Link not valid', 'This unsubscribe link is not valid or has expired.', null));
  });

  app.post('/api/email/unsubscribe/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const email = await withTenant(config.tenantId, (c) => unsubscribeByToken(c, config.tenantId, token));
    const wantsHtml = String(req.headers.accept ?? '').includes('text/html');
    if (wantsHtml) {
      return reply
        .header('Cache-Control', 'no-store')
        .type('text/html')
        .send(email ? unsubscribePage('You are unsubscribed', 'You will not receive more marketing email from us.', null) : unsubscribePage('Link not valid', 'This unsubscribe link is not valid or has expired.', null));
    }
    if (!email) return reply.code(404).send({ error: 'not_found' });
    return { ok: true, unsubscribed: true };
  });

  // ---------- Phase 2: reports and daily report ----------
  app.get('/api/reports', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getReports(c, config.tenantId));
  });

  // ---------- Phase 2: AI assistant, reply drafts, coach, call scoring ----------
  app.get('/api/ai/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await aiStatus();
  });

  app.post('/api/ai/assistant', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = aiAssistantSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => assistantAsk(c, config.tenantId, parsed.data, user.id, req.ip));
      return result;
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/ai/coach', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = aiCoachSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await coachReply(pool, config.tenantId, parsed.data);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/ai/score', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = aiScoreSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await scoreCall(parsed.data, pool, config.tenantId, user.id, req.ip);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/ai/case', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = aiCaseSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await caseReview(pool, config.tenantId, parsed.data, user.id, req.ip);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/coach/progress', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await coachProgress(pool, config.tenantId, user.id);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/certifications', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const certifications = await withTenant(config.tenantId, (c) => listCoachCertifications(c, config.tenantId, user.id));
    return { certifications };
  });

  app.get('/api/coach/team', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return await withTenant(config.tenantId, (c) => coachTeam(c, config.tenantId));
  });

  app.get('/api/coach/team/:userId', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { userId } = req.params as { userId: string };
    if (!UUID_RE.test(userId)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => coachTeamMember(c, config.tenantId, userId));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // ---------- Team accountability: coaching tasks, weekly scorecards, certificate gate ----------
  app.get('/api/coach/tasks', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const q = req.query as { all?: string };
    const wantAll = q.all === '1' || q.all === 'true';
    if (wantAll && !isAdminRole(user.role)) return reply.code(403).send({ error: 'forbidden' });
    const tasks = await withTenant(config.tenantId, (c) =>
      listCoachTasks(c, config.tenantId, wantAll ? {} : { assignedTo: user.id }),
    );
    return tasks;
  });

  app.post('/api/coach/tasks', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = coachTaskCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const task = await withTenant(config.tenantId, (c) => createCoachTask(c, config.tenantId, user.id, parsed.data, req.ip));
      return reply.code(201).send({ task });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.patch('/api/coach/tasks/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = coachTaskUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const task = await withTenant(config.tenantId, (c) =>
        updateCoachTask(c, config.tenantId, { id: user.id, role: user.role }, id, parsed.data, req.ip),
      );
      return { task };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.delete('/api/coach/tasks/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteCoachTask(c, config.tenantId, user.id, id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/scorecards', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return await withTenant(config.tenantId, (c) => coachScorecards(c, config.tenantId));
  });

  app.get('/api/coach/gate', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await withTenant(config.tenantId, (c) => coachGateStatus(c, config.tenantId, user.id, user.role));
  });

  app.put('/api/coach/gate', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = coachGateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    const settings = await withTenant(config.tenantId, (c) => setCoachGate(c, config.tenantId, user.id, parsed.data, req.ip));
    return { settings };
  });

  // ---------- Business Protection AI Coach: brief from one saved business record ----------
  app.post('/api/coach/business', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = businessCoachSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const brief = await withTenant(config.tenantId, (c) => businessCoachBrief(c, config.tenantId, user.id, parsed.data, req.ip));
      return { brief };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // ---------- AI Coach Studio: scenario builder, saved scenarios, line coach and plan ----------
  app.post('/api/coach/scenarios/generate', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = coachScenarioGenSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => coachGenerateScenario(parsed.data, c, config.tenantId, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/scenarios', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const scenarios = await withTenant(config.tenantId, (c) => listCoachScenarios(c, config.tenantId, user.id));
    return { scenarios };
  });

  app.post('/api/coach/scenarios', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = coachScenarioSaveSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const scenario = await withTenant(config.tenantId, (c) => saveCoachScenario(c, config.tenantId, user.id, parsed.data, req.ip));
      return reply.code(201).send({ scenario });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.delete('/api/coach/scenarios/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteCoachScenario(c, config.tenantId, user.id, id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/line', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = coachLineSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await coachLineFeedback(parsed.data);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/plan', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const plan = await withTenant(config.tenantId, (c) => latestCoachPlan(c, config.tenantId, user.id));
    return { plan };
  });

  app.get('/api/coach/sessions/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const session = await withTenant(config.tenantId, (c) => coachSessionDetail(c, config.tenantId, user.id, id));
      return { session };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/plan', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = coachPlanSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => coachPlan(c, config.tenantId, user.id, parsed.data, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/inbox/conversations/:id/suggest', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = inboxSuggestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => suggestReply(c, config.tenantId, id, parsed.data.model ?? null));
      return result;
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 4: knowledge base, study coach and live call copilot ----------
  app.get('/api/kb/documents', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => listDocuments(c, config.tenantId));
  });

  app.post('/api/kb/documents', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = kbDocumentSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const doc = await withTenant(config.tenantId, (c) => addDocument(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send({ document: doc });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/api/kb/documents/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteDocument(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/ai/study', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = aiStudySchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await studyAnswer(pool, config.tenantId, parsed.data, user.id, req.ip);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/ai/live-suggest', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = aiLiveSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await liveSuggest(pool, config.tenantId, parsed.data, user.id, req.ip);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 3: Media Studio (voice clone, speech, job queue, provider router) ----------
  app.get('/api/media/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => mediaStatus(c, config.tenantId));
  });

  app.get('/api/media/voices', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const voices = await withTenant(config.tenantId, (c) => listVoices(c, config.tenantId));
    return { voices };
  });

  app.post('/api/media/voices', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaVoiceCloneSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => createVoiceClone(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/media/voices/import', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaVoiceImportSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => importVoice(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/media/catalog', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getMediaCatalog(c, config.tenantId));
  });

  app.post('/api/media/avatars/photo', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaPhotoAvatarSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => createPhotoAvatar(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/media/script-assist', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaScriptAssistSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await studioScript(parsed.data);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/media/projects', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const projects = await withTenant(config.tenantId, (c) => listProjects(c, config.tenantId));
    return { projects };
  });

  app.post('/api/media/projects', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaProjectSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => createProject(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.patch('/api/media/projects/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = mediaProjectUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => updateProject(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return result;
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.delete('/api/media/projects/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteProject(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/media/jobs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const jobs = await withTenant(config.tenantId, (c) => listJobs(c, config.tenantId));
    return { jobs };
  });

  app.post('/api/media/jobs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaSpeechSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => createSpeechJob(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/media/jobs/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => getJob(c, config.tenantId, id));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/media/jobs/avatar', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaAvatarSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => createAvatarVideoJob(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  const sendJobMedia = async (req: FastifyRequest, reply: FastifyReply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const media = await withTenant(config.tenantId, (c) => getJobAudio(c, config.tenantId, id));
      reply.header('Content-Type', media.mime);
      reply.header('Content-Disposition', `inline; filename="aqtively-${id}.media"`);
      reply.header('Cache-Control', 'private, no-store');
      return reply.send(media.buffer);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  };
  app.get('/api/media/jobs/:id/media', sendJobMedia);
  app.get('/api/media/jobs/:id/audio', sendJobMedia);

  // Worker endpoints: token auth (x-worker-token), no user login.
  app.post('/api/media/worker/claim', async (req, reply) => {
    if (!workerAuthorized(req.headers['x-worker-token'])) return reply.code(401).send({ error: 'worker_unauthorized' });
    const parsed = mediaWorkerClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const job = await claimJob(parsed.data.worker_id || 'worker');
    return { job };
  });

  app.post('/api/media/worker/jobs/:id/complete', { bodyLimit: 24 * 1024 * 1024 }, async (req, reply) => {
    if (!workerAuthorized(req.headers['x-worker-token'])) return reply.code(401).send({ error: 'worker_unauthorized' });
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = mediaWorkerCompleteSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await completeJob(id, parsed.data);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/media/worker/jobs/:id/fail', async (req, reply) => {
    if (!workerAuthorized(req.headers['x-worker-token'])) return reply.code(401).send({ error: 'worker_unauthorized' });
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = mediaWorkerFailSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await failJob(id, parsed.data.error);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- leads, bookings, settings ----------

  app.get('/api/leads', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const q = req.query as { tab?: string; q?: string; sort?: string; language?: string; business?: string };
    const rows = await withTenant(config.tenantId, (c) =>
      listLeads(c, { tab: q.tab, q: q.q, sort: q.sort, language: q.language, business: q.business }, config.tenantId),
    );
    return { leads: rows };
  });

  // ---------- bookings ----------
  app.get('/api/bookings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const rows = await withTenant(config.tenantId, (c) => listBookings(c, config.tenantId));
    return { bookings: rows };
  });

  // ---------- Appointment alerts and missed appointments ----------
  app.get('/api/appointments/alerts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, async (c) => {
      await processDueAppointmentAlerts(c, config.tenantId);
      const popups = await listAppointmentAlertPopups(c, config.tenantId);
      const recent = await listRecentAppointmentAlerts(c, config.tenantId);
      return { popups, recent };
    });
  });

  app.post('/api/appointments/alerts/:id/ack', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const ok = await withTenant(config.tenantId, (c) => acknowledgeAppointmentAlert(c, config.tenantId, id));
    if (!ok) return reply.code(404).send({ error: 'not_found' });
    return { ok: true };
  });

  app.get('/api/appointments/missed', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const missed = await withTenant(config.tenantId, async (c) => {
      try {
        await syncJdiMissedTriggers(c, config.tenantId);
        await processDueJdiSends(c, config.tenantId);
      } catch {
        // JDI automation is best effort; missed appointments list must still load.
      }
      return listMissedAppointments(c, config.tenantId);
    });
    return { missed };
  });

  // ---------- Phase 19: calendar events for leads ----------
  app.get('/api/calendar/events', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const q = req.query as { from?: string; to?: string };
    const fromDate = q.from ? new Date(q.from) : new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const toDate = q.to ? new Date(q.to) : new Date(Date.now() + 60 * 24 * 60 * 60 * 1000);
    if (Number.isNaN(fromDate.getTime()) || Number.isNaN(toDate.getTime()) || fromDate >= toDate) {
      return reply.code(422).send({ error: 'validation_error' });
    }
    const events = await withTenant(config.tenantId, (c) =>
      listCalendarEvents(c, config.tenantId, fromDate.toISOString(), toDate.toISOString()),
    );
    return { events };
  });

  app.post('/api/calendar/events', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = calendarEventCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const event = await withTenant(config.tenantId, async (c) => {
        const created = await createLeadEvent(c, config.tenantId, parsed.data, user.id, req.ip);
        await processDueAppointmentAlerts(c, config.tenantId);
        return created;
      });
      return reply.code(201).send({ event });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.patch('/api/calendar/events/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = calendarEventUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const event = await withTenant(config.tenantId, async (c) => {
        const updated = await updateLeadEvent(c, config.tenantId, id, parsed.data, user.id, req.ip);
        await processDueAppointmentAlerts(c, config.tenantId);
        return updated;
      });
      return { event };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/api/calendar/events/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteLeadEvent(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- white-label settings ----------
  app.get('/api/settings/branding', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const branding = await withTenant(config.tenantId, (c) => getBranding(c, config.tenantId));
    return { branding };
  });

  app.patch('/api/settings/branding', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = brandingSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({
        error: parsed.error.issues[0]?.message ?? 'validation_error',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const branding = await withTenant(config.tenantId, (c) =>
      updateBranding(c, config.tenantId, parsed.data, user.id, req.ip),
    );
    return { branding };
  });

  app.get('/api/settings/integrations', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return {
      ingest_key: config.demoIngestKey || null,
      lead_ingest_path: '/api/v1/ingest/leads',
      calendar_booking_path: '/api/v1/calendar/bookings',
      chat_widget_path: '/aqtively-chat.js',
      ai: await aiStatus(),
    };
  });

  app.post('/api/leads', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = manualLeadSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({
        error: parsed.error.issues[0]?.message ?? 'validation_error',
        issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })),
      });
    }
    const { source_key, ...leadData } = parsed.data;
    try {
      const result = await withTenant(config.tenantId, (c) =>
        createLead(c, config.tenantId, leadData, {
          sourceKey: source_key?.trim() || 'manual',
          assignedUserId: user.id,
          actorType: 'user',
          actorUserId: user.id,
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        }),
      );
      kickPushOutbox();
      return reply.code(201).send({
        lead_id: result.leadId,
        person_id: result.personId,
        score: result.score,
        possible_duplicate: result.possibleDuplicate,
        do_not_contact: result.doNotContact,
      });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // CSV import: one row = one lead. Duplicates are skipped; bad rows are reported.
  app.post('/api/leads/import', { bodyLimit: 2 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = importLeadsSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    }
    const sourceRows = await withTenant(config.tenantId, (c) =>
      c.query('select source_key from lead_sources where tenant_id = $1', [config.tenantId]),
    );
    const validSources = new Set(sourceRows.rows.map((r) => String(r.source_key)));
    const requested = parsed.data.source_key;
    const defaultSourceKey = requested && validSources.has(requested)
      ? requested
      : validSources.has('manual')
        ? 'manual'
        : ([...validSources][0] ?? 'manual');
    const prepared = prepareLeadImport(parsed.data.csv, validSources, defaultSourceKey, parsed.data.language ?? 'en');
    if (prepared.fatal) return reply.code(422).send({ error: prepared.fatal });

    // Batched writes: one transaction per 50 rows, with a savepoint per row.
    const results: ImportRowOutcome[] = [];
    for (let i = 0; i < prepared.rows.length; i += IMPORT_BATCH_SIZE) {
      const batch = prepared.rows.slice(i, i + IMPORT_BATCH_SIZE);
      const batchResults = await withTenant(config.tenantId, (c) =>
        runLeadImportBatch(c, config.tenantId, batch, { userId: user.id, ip: req.ip }),
      );
      results.push(...batchResults);
    }
    const imported = results.filter((r) => r.status === 'imported').length;
    const skipped = results.filter((r) => r.status === 'skipped').length;
    const failed = results.filter((r) => r.status === 'failed').length;
    return reply.code(201).send({ total: results.length, imported, skipped, failed, results });
  });

  app.get('/api/leads/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const detail = await withTenant(config.tenantId, (c) => getLeadDetail(c, id, config.tenantId));
    if (!detail) return reply.code(404).send({ error: 'not_found' });
    const lead = (detail as { lead?: { product_interest?: string | null } }).lead;
    const certificate_gate = lead
      ? await withTenant(config.tenantId, (c) =>
          coachGateForLead(c, config.tenantId, user.id, user.role, lead.product_interest ?? null),
        )
      : { applies: false, missing: [] };
    return { ...(detail as Record<string, unknown>), certificate_gate };
  });

  // Move a lead to a new stage and/or set its next step.
  app.patch('/api/leads/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = leadUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(config.tenantId, async (c) => {
        if (parsed.data.status) {
          await assertCertificateGate(c, config.tenantId, { id: user.id, role: user.role }, id, parsed.data.status);
        }
        return updateLead(c, config.tenantId, id, parsed.data, user.id, req.ip);
      });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // Add one referral to a lead. The referral becomes a new lead linked to this one.
  app.post('/api/leads/:id/referrals', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = referralCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const referral = await withTenant(config.tenantId, (c) =>
        createReferral(
          c, config.tenantId, id, parsed.data, user.id, req.ip,
          typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        ),
      );
      return reply.code(201).send({ referral });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 12: carrier match mini app ----------
  app.get('/api/carriers', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const carriers = await withTenant(config.tenantId, (c) => listCarriers(c, config.tenantId));
    return { carriers };
  });

  app.post('/api/carriers', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = carrierSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const carrier = await withTenant(config.tenantId, (c) =>
        createCarrier(c, config.tenantId, parsed.data, user.id, req.ip),
      );
      return reply.code(201).send({ carrier });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.patch('/api/carriers/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = carrierSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const carrier = await withTenant(config.tenantId, (c) =>
        updateCarrier(c, config.tenantId, id, parsed.data, user.id, req.ip),
      );
      return { carrier };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/api/carriers/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteCarrier(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Medication search linked to conditions (used by the mini app and the Coach case review).
  app.get('/api/carriers/medications', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { q } = req.query as { q?: string };
    return { medications: searchMedications(typeof q === 'string' ? q : '') };
  });

  // Run the match without saving. The mini app calls this as the answers change.
  app.post('/api/carriers/match', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = qualifyAnswersSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) => matchForTenant(c, config.tenantId, parsed.data));
      return { result };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Save the answers on a lead and return the new match. One saved set per lead.
  app.put('/api/leads/:id/qualification', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = qualifyAnswersSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const saved = await withTenant(config.tenantId, async (c) => {
        const result = await matchForTenant(c, config.tenantId, parsed.data);
        return saveQualification(c, config.tenantId, id, parsed.data, result, user.id, req.ip);
      });
      return { qualification: saved };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Choose one carrier for a lead, or clear the choice with carrier_id: null.
  app.put('/api/leads/:id/chosen-carrier', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = chosenCarrierSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) =>
        setChosenCarrier(c, config.tenantId, id, parsed.data.carrier_id, user.id, req.ip),
      );
      return result;
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Business Protection workspace: records, owners and key people, advisors, coverage ----------
  function businessFail(reply: FastifyReply, e: unknown): FastifyReply | never {
    if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
    throw e;
  }

  app.get('/api/businesses', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const businesses = await withTenant(config.tenantId, (c) => listBusinesses(c, config.tenantId));
    return { businesses };
  });

  app.post('/api/businesses', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = businessSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => createBusiness(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.get('/api/businesses/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const business = await withTenant(config.tenantId, (c) => getBusinessDetail(c, config.tenantId, id));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.patch('/api/businesses/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => updateBusiness(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.delete('/api/businesses/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteBusiness(c, config.tenantId, id, user.id, req.ip));
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.post('/api/businesses/:id/people', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessPersonSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => addBusinessPerson(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.patch('/api/businesses/:id/people/:personRowId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, personRowId } = req.params as { id: string; personRowId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessPersonSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => updateBusinessPerson(c, config.tenantId, id, personRowId, parsed.data, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.delete('/api/businesses/:id/people/:personRowId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, personRowId } = req.params as { id: string; personRowId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const business = await withTenant(config.tenantId, (c) => deleteBusinessPerson(c, config.tenantId, id, personRowId, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.post('/api/businesses/:id/advisors', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessAdvisorSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => addBusinessAdvisor(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.patch('/api/businesses/:id/advisors/:advisorId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, advisorId } = req.params as { id: string; advisorId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessAdvisorSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => updateBusinessAdvisor(c, config.tenantId, id, advisorId, parsed.data, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.delete('/api/businesses/:id/advisors/:advisorId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, advisorId } = req.params as { id: string; advisorId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const business = await withTenant(config.tenantId, (c) => deleteBusinessAdvisor(c, config.tenantId, id, advisorId, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.post('/api/businesses/:id/coverage', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessCoverageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => addBusinessCoverage(c, config.tenantId, id, parsed.data, user.id, req.ip));
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.patch('/api/businesses/:id/coverage/:coverageId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, coverageId } = req.params as { id: string; coverageId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessCoverageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, (c) => updateBusinessCoverage(c, config.tenantId, id, coverageId, parsed.data, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.delete('/api/businesses/:id/coverage/:coverageId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, coverageId } = req.params as { id: string; coverageId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const business = await withTenant(config.tenantId, (c) => deleteBusinessCoverage(c, config.tenantId, id, coverageId, user.id, req.ip));
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  // Business Protection step 3: save the 12-question assessment and get scores, estimates and strategies.
  app.post('/api/businesses/:id/assessment', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = assessmentSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await saveAssessment(c, config.tenantId, id, parsed.data, { userId: user.id, ip: req.ip, source: 'crm' });
        return getBusinessDetail(c, config.tenantId, id);
      });
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  // Business Protection step 4: business carrier match and requirement checklist.
  app.post('/api/businesses/:id/matches', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessMatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await saveBusinessMatch(c, config.tenantId, id, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.delete('/api/businesses/:id/matches/:matchId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, matchId } = req.params as { id: string; matchId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await deleteBusinessMatch(c, config.tenantId, id, matchId, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.put('/api/businesses/:id/matches/:matchId/chosen-carrier', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, matchId } = req.params as { id: string; matchId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessMatchCarrierSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await chooseBusinessMatchCarrier(c, config.tenantId, id, matchId, parsed.data.carrier_id, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.post('/api/businesses/:id/matches/:matchId/requirements', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, matchId } = req.params as { id: string; matchId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessMatchRequirementCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await addBusinessMatchRequirement(c, config.tenantId, id, matchId, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.patch('/api/businesses/:id/matches/:matchId/requirements/:requirementId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, matchId, requirementId } = req.params as { id: string; matchId: string; requirementId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessMatchRequirementUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await updateBusinessMatchRequirement(c, config.tenantId, id, matchId, requirementId, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  // Business Protection step 5: case file, document vault and saved AI coach brief.
  app.get('/api/businesses/:id/case-file', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const caseFile = await withTenant(config.tenantId, (c) => getBusinessCaseFile(c, config.tenantId, id));
      return { case_file: caseFile };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.post('/api/businesses/:id/documents', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = businessDocumentSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await addBusinessDocument(c, config.tenantId, id, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return reply.code(201).send({ business });
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.get('/api/businesses/:id/documents/:docId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, docId } = req.params as { id: string; docId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const document = await withTenant(config.tenantId, (c) => getBusinessDocumentData(c, config.tenantId, id, docId, user.id, req.ip));
      return { document };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.delete('/api/businesses/:id/documents/:docId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id, docId } = req.params as { id: string; docId: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const business = await withTenant(config.tenantId, async (c) => {
        await deleteBusinessDocument(c, config.tenantId, id, docId, user.id, req.ip);
        return getBusinessDetail(c, config.tenantId, id);
      });
      return { business };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  app.get('/api/businesses/:id/coach-brief', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const brief = await withTenant(config.tenantId, (c) => latestBusinessBrief(c, config.tenantId, id));
      return { brief };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  // ---------- Phase 11 / 13: shared call scripts (team library) ----------
  app.get('/api/scripts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const scripts = await withTenant(config.tenantId, (c) => listScripts(c, config.tenantId));
    return { scripts };
  });

  app.post('/api/scripts', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = scriptCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const script = await withTenant(config.tenantId, (c) =>
        createScript(c, config.tenantId, parsed.data, user.id, req.ip),
      );
      return reply.code(201).send({ script });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.patch('/api/scripts/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = scriptRenameSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const script = await withTenant(config.tenantId, (c) =>
        renameScript(c, config.tenantId, id, parsed.data, user.id, req.ip),
      );
      return { script };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/api/scripts/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) =>
        deleteScript(c, config.tenantId, id, user.id, req.ip),
      );
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Pick which library scripts show on one lead. Any signed-in user can pick.
  app.put('/api/leads/:id/scripts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = leadScriptsSetSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const scripts = await withTenant(config.tenantId, (c) =>
        setLeadScripts(c, config.tenantId, id, parsed.data.script_ids, user.id, req.ip),
      );
      return { scripts };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 16: click-to-call from the CRM (iPhone bridge through Twilio) ----------
  app.get('/api/dial/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await withTenant(config.tenantId, (c) => getDialSettings(c, config.tenantId, user.id));
  });

  app.put('/api/dial/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = dialPhoneSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) =>
        setDialPhone(c, config.tenantId, user.id, parsed.data.phone, req.ip),
      );
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/dial/call', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = dialCallSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const call = await withTenant(config.tenantId, (c) =>
        startBridgeCall(c, config.tenantId, user.id, parsed.data.lead_id, req.ip),
      );
      return call;
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // Public TwiML endpoint that Twilio fetches when the user answers their iPhone.
  // No login: protected by the short-lived signed token in the URL.
  app.get('/api/voice/bridge/twiml', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const answeredBy = q.AnsweredBy ?? q.answeredBy ?? null;
    const { status, xml } = bridgeTwiml(q.token, answeredBy);
    return reply.code(status).type('text/xml; charset=utf-8').send(xml);
  });

  // ---------- Phase 9 / 17: delete leads ----------
  // One lead: owners, admins, and agents with the delete permission.
  // Bulk delete: owners and admins only.
  app.delete('/api/leads/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!canDeleteOneLead(user)) return reply.code(403).send({ error: 'forbidden' });
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const result = await withTenant(config.tenantId, (c) => softDeleteLeads(c, config.tenantId, [id], user.id, req.ip));
    if (result.deleted.length === 0) return reply.code(404).send({ error: 'not_found' });
    return { deleted: result.deleted, not_found: result.not_found };
  });

  app.post('/api/leads/bulk-delete', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = leadIdsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(config.tenantId, (c) =>
      softDeleteLeads(c, config.tenantId, parsed.data.lead_ids, user.id, req.ip),
    );
    return result;
  });

  // Change the call language for selected leads (English ↔ Spanish).
  app.post('/api/leads/bulk-language', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = leadLanguageBulkSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(config.tenantId, (c) =>
      bulkUpdateLeadLanguage(c, config.tenantId, parsed.data.lead_ids, parsed.data.language, user.id, req.ip),
    );
    return result;
  });

  // ---------- Phase 25: JDI ringless voicemail and text queue ----------
  app.get('/api/jdi/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    await withTenant(config.tenantId, async (c) => {
      try {
        await syncJdiMissedTriggers(c, config.tenantId);
        await processDueJdiSends(c, config.tenantId);
      } catch {
        // Status must load even if the timer work fails.
      }
    });
    return withTenant(config.tenantId, (c) => getJdiStatus(c, config.tenantId));
  });

  app.patch('/api/jdi/settings', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = jdiSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', details: parsed.error.flatten() });
    return withTenant(config.tenantId, (c) => updateJdiSettings(c, config.tenantId, parsed.data, req.ip));
  });

  app.post('/api/jdi/audio/upload', { bodyLimit: 14 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = jdiAudioUploadSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, (c) => uploadJdiAudio(c, config.tenantId, parsed.data));
  });

  app.post('/api/jdi/audio/tts', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = jdiTtsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, (c) => generateJdiTts(c, config.tenantId, parsed.data));
  });

  app.post('/api/jdi/send', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = jdiSendSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(config.tenantId, async (c) => {
      const out = await createJdiSends(c, config.tenantId, parsed.data.lead_ids, {
        trigger: 'manual', scheduled_at: parsed.data.scheduled_at ?? null, channel: parsed.data.channel,
      }, user.id, req.ip);
      try {
        await processDueJdiSends(c, config.tenantId);
      } catch {
        // Scheduled send stays in the queue if immediate processing fails.
      }
      return out;
    });
    return result;
  });

  app.post('/api/jdi/sends/:id/action', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = jdiSendActionSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, (c) => actOnJdiSend(c, config.tenantId, String((req.params as { id: string }).id), parsed.data.action));
  });

  // ---------- Phase 8: texts (SMS) and voice drops ----------
  app.get('/api/messages/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getMessageStatus(c, config.tenantId));
  });

  app.post('/api/messages/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = messageCampaignSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(config.tenantId, (c) =>
        createMessageCampaign(c, config.tenantId, parsed.data, user.id, req.ip),
      );
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Worker routes (x-message-token), no user login.
  const messageGate = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const header = req.headers['x-message-token'];
    const token = typeof header === 'string' && header.trim() ? header.trim() : null;
    if (!process.env.MESSAGE_WORKER_TOKEN?.trim()) {
      reply.code(503).send({ error: 'messages_not_configured' });
      return false;
    }
    if (!messageWorkerAuthorized(token)) {
      reply.code(401).send({ error: 'message_worker_unauthorized' });
      return false;
    }
    return true;
  };

  app.post('/api/messages/worker/claim', async (req, reply) => {
    if (!messageGate(req, reply)) return;
    const parsed = messageWorkerClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, (c) => claimMessageJob(c, config.tenantId, parsed.data.worker_id || 'worker'));
  });

  app.post('/api/messages/worker/jobs/:id/complete', async (req, reply) => {
    if (!messageGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = messageWorkerCompleteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => completeMessageJob(c, config.tenantId, id, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/leads/:id/activities', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = noteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const activity = await withTenant(config.tenantId, (c) =>
        addNote(c, config.tenantId, id, parsed.data.body, user.id, req.ip),
      );
      return reply.code(201).send({ activity });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/dashboard', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getDashboard(c, config.tenantId));
  });

  // ---------- Web push notifications (phone alerts for new leads and new messages) ----------
  // ---------- Prospecting automations (off until the owner turns each one on) ----------
  app.get('/api/automations', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, async (c) => ({ automations: await listAutomations(c, config.tenantId) }));
  });

  app.get('/api/automations/runs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const q = req.query as { key?: string };
    return withTenant(config.tenantId, async (c) => ({ runs: await listRuns(c, config.tenantId, q.key ?? null) }));
  });

  app.get('/api/automations/followups', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, async (c) => ({ due: await listFollowupDue(c, config.tenantId) }));
  });

  app.post('/api/automations/reactivation/preview', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = reactivationPreviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, (c) => previewReactivation(c, config.tenantId, parsed.data));
  });

  app.post('/api/automations/reactivation/send', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = reactivationSendSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, async (c) => sendReactivation(c, config.tenantId, parsed.data, user.id));
  });

  app.get('/api/automations/digest/preview', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const q = req.query as { locale?: string };
    return withTenant(config.tenantId, async (c) => {
      const res = await sendWeeklyDigest(c, config.tenantId, user.id, { previewLocale: q.locale === 'es' ? 'es' : 'en' });
      return { text: res.text };
    });
  });

  app.post('/api/automations/digest/send', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, async (c) => {
      const res = await sendWeeklyDigest(c, config.tenantId, user.id);
      return { sent: res.sent, reason: res.reason ?? null, text: res.text };
    });
  });

  app.post('/api/automations/:key/run', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    return withTenant(config.tenantId, async (c) => ({ result: await runAutomationNow(c, config.tenantId, key, user.id) }));
  });

  app.patch('/api/automations/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    const parsed = automationUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, async (c) => ({
      automation: await updateAutomation(c, config.tenantId, key, parsed.data, user.id, req.ip ?? null),
    }));
  });

  // Lead tasks (created by automations; the agent marks them done or dismissed).
  app.get('/api/leads/:id/tasks', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    return withTenant(config.tenantId, async (c) => ({ tasks: await listLeadTasks(c, config.tenantId, id) }));
  });

  app.patch('/api/leads/:id/tasks/:taskId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { taskId } = req.params as { id: string; taskId: string };
    const status = (req.body as { status?: string } | null)?.status;
    if (!UUID_RE.test(taskId) || (status !== 'open' && status !== 'done' && status !== 'dismissed')) {
      return reply.code(422).send({ error: 'validation_error' });
    }
    return withTenant(config.tenantId, async (c) => ({ task: await updateLeadTaskStatus(c, config.tenantId, taskId, status) }));
  });

  app.get('/api/push/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getPushSettings(c, config.tenantId, user.id));
  });

  app.post('/api/push/subscribe', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = pushSubscribeSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const settings = await withTenant(config.tenantId, (c) =>
        savePushSubscription(c, config.tenantId, user.id, parsed.data, typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null),
      );
      return reply.code(201).send(settings);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/push/unsubscribe', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = pushUnsubscribeSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(config.tenantId, (c) => removePushSubscription(c, config.tenantId, user.id, parsed.data.endpoint));
  });

  app.patch('/api/push/preferences', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = pushPreferencesSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => updatePushPreferences(c, config.tenantId, user.id, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/push/test', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await withTenant(config.tenantId, (c) => sendTestPush(c, config.tenantId, user.id));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Growth suite: reviews, social planner, landing pages, payments, receptionist, reports, workflows ----------
  const growthBaseUrl = (req: FastifyRequest): string => {
    if (config.publicBaseUrl) return config.publicBaseUrl;
    // Browser requests carry the real site origin. Use it before proxy headers.
    const originHeader = String(req.headers.origin ?? '').trim();
    if (/^https?:\/\/[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(originHeader)) return originHeader;
    const proto = String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]?.trim();
    const rawHost = String(req.headers['x-forwarded-host'] ?? '').split(',')[0]?.trim() || String(req.headers.host ?? 'localhost');
    // Reject header injection: only a plain host name with an optional port is allowed.
    const host = /^[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i.test(rawHost) ? rawHost : 'localhost';
    return `${proto === 'http' ? 'http' : 'https'}://${host}`;
  };
  const growthError = (reply: FastifyReply, e: unknown) => {
    if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
    throw e;
  };
  const validationMessage = (issues: { message?: string }[]) => issues[0]?.message ?? 'validation_error';

  // Public review page and API.
  app.get('/r/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const data = await withTenant(config.tenantId, (c) => getPublicReview(c, config.tenantId, token));
    if (!data) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>Review link not found.</p>');
    return reply
      .header('Cache-Control', 'no-store')
      .type('text/html')
      .send(reviewPageHtml({ brand_name: data.brand_name, color_primary: data.color_primary, customer_name: data.customer_name, status: data.status }, token));
  });

  app.post('/api/v1/reviews/:token', async (req, reply) => {
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const { token } = req.params as { token: string };
    const parsed = reviewSubmitSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: 'Choose a star rating from 1 to 5.' });
    try {
      return await withTenant(config.tenantId, (c) => submitReview(c, config.tenantId, token, parsed.data));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public landing pages.
  app.get('/s/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const data = await withTenant(config.tenantId, (c) => getPublicLandingPage(c, config.tenantId, slug));
    if (!data) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>This page is not published.</p>');
    return reply.header('Cache-Control', 'no-store').type('text/html').send(renderLandingHtml(data.page, data.brand));
  });

  app.post('/api/v1/sites/:slug/submit', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = landingSubmitSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const result = await withTenant(config.tenantId, (c) =>
        submitLandingPage(c, config.tenantId, slug, parsed.data, {
          ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        }),
      );
      kickPushOutbox();
      return reply.code(201).send(result);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public payment page.
  app.get('/pay/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const data = await withTenant(config.tenantId, (c) => getPublicPayment(c, config.tenantId, token));
    if (!data) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>Payment link not found.</p>');
    return reply.header('Cache-Control', 'no-store').type('text/html').send(renderPaymentHtml(data, growthBaseUrl(req)));
  });

  app.get('/api/v1/payments/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const data = await withTenant(config.tenantId, (c) => getPublicPayment(c, config.tenantId, token));
    if (!data) return reply.code(404).send({ error: 'not_found' });
    return { status: data.payment.status, description: data.payment.description, amount_cents: data.payment.amount_cents, currency: data.payment.currency, brand_name: data.brand.brand_name };
  });

  app.post('/api/v1/payments/:token/sync', async (req, reply) => {
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const { token } = req.params as { token: string };
    try {
      const existing = await withTenant(config.tenantId, (c) => getPaymentRequestByToken(c, config.tenantId, token));
      if (!existing) return reply.code(404).send({ error: 'not_found', message: 'Payment link not found.' });
      if (existing.status !== 'paid' && existing.stripe_session_id) {
        // Network call runs outside the database transaction.
        const paid = await fetchStripeSessionPaid(existing.stripe_session_id);
        if (paid) {
          const updated = await withTenant(config.tenantId, (c) => applyStripePaid(c, config.tenantId, existing.id));
          return { status: updated.status };
        }
      }
      return { status: existing.status };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public AI receptionist chat and missed-call text-back hook. Each agency website origin must be on the allowlist.
  const receptionistCors = async (req: FastifyRequest, reply: FastifyReply): Promise<void> => {
    const origin = String(req.headers.origin ?? '').trim().replace(/\/+$/, '');
    if (!origin) return;
    let allowed: string[] = [];
    try {
      const settings = await withTenant(config.tenantId, (c) => getGrowthSettings(c, config.tenantId));
      allowed = settings.receptionist_allowed_origins.split(/[\s,]+/).map((s) => s.trim().replace(/\/+$/, '')).filter(Boolean);
    } catch {
      allowed = [];
    }
    if (!allowed.includes(origin)) return;
    reply.header('Access-Control-Allow-Origin', origin);
    reply.header('Vary', 'Origin');
    reply.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
    reply.header('Access-Control-Allow-Headers', 'content-type');
    reply.header('Access-Control-Max-Age', '600');
  };

  app.options('/api/v1/receptionist/chat', async (req, reply) => {
    await receptionistCors(req, reply);
    return reply.code(204).send();
  });

  app.post('/api/v1/receptionist/chat', async (req, reply) => {
    await receptionistCors(req, reply);
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = receptionistChatSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await receptionistAnswerFlow(config.tenantId, parsed.data);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.options('/api/v1/receptionist/missed-call', async (req, reply) => {
    await receptionistCors(req, reply);
    return reply.code(204).send();
  });

  app.post('/api/v1/receptionist/missed-call', async (req, reply) => {
    await receptionistCors(req, reply);
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = missedCallSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => recordMissedCall(c, config.tenantId, parsed.data));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Social publishing worker (x-social-token).
  const socialGate = (req: FastifyRequest, reply: FastifyReply): boolean => {
    if (!socialStatus().worker_configured) {
      reply.code(503).send({ error: 'social_not_configured' });
      return false;
    }
    if (!socialWorkerAuthorized(req.headers['x-social-token'])) {
      reply.code(401).send({ error: 'social_worker_unauthorized' });
      return false;
    }
    return true;
  };

  app.post('/api/social/worker/claim', async (req, reply) => {
    if (!socialGate(req, reply)) return;
    const workerId = String((req.body as { worker_id?: string } | null)?.worker_id ?? 'worker').slice(0, 80);
    return withTenant(config.tenantId, (c) => claimSocialPost(c, config.tenantId, workerId));
  });

  app.post('/api/social/worker/posts/:id/complete', async (req, reply) => {
    if (!socialGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const body = (req.body ?? {}) as { ok?: boolean; external_id?: string; error?: string };
    try {
      return await withTenant(config.tenantId, (c) =>
        completeSocialPost(c, config.tenantId, id, { ok: body.ok !== false, external_id: body.external_id ?? null, error: body.error ?? null }),
      );
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Authenticated Growth suite routes.
  app.get('/api/growth/overview', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(config.tenantId, (c) => getGrowthOverview(c, config.tenantId));
  });

  app.patch('/api/growth/settings', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = growthSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const settings = await withTenant(config.tenantId, (c) => updateGrowthSettings(c, config.tenantId, parsed.data, user.id, req.ip));
      return { settings };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/reviews', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = reviewCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const review = await withTenant(config.tenantId, (c) => createReviewRequest(c, config.tenantId, parsed.data, user.id, req.ip));
      return reply.code(201).send({ review });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/reviews/:id/send', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const result = await withTenant(config.tenantId, (c) => sendReviewRequest(c, config.tenantId, id, growthBaseUrl(req), user.id, req.ip));
      return result;
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/reviews/:id/ai-reply', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const model = String((req.body as { model?: string } | null)?.model ?? '').trim() || null;
    try {
      return await suggestReviewReplyFlow(config.tenantId, id, model);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/reviews/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = reviewUpdateRequestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const review = await withTenant(config.tenantId, (c) => updateReviewRequest(c, config.tenantId, id, parsed.data));
      return { review };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/reviews/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteReviewRequest(c, config.tenantId, id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/social/posts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = socialPostSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const created = await withTenant(config.tenantId, (c) => createSocialPost(c, config.tenantId, parsed.data, user.id, req.ip, growthBaseUrl(req)));
      let post = created;
      if (parsed.data.publish_now) {
        try {
          post = await publishSocialPostFlow(config.tenantId, created.id);
        } catch (e) {
          await withTenant(config.tenantId, (c) => deleteSocialPost(c, config.tenantId, created.id)).catch(() => {});
          throw e;
        }
      }
      return reply.code(201).send({ post });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/social/ai-draft', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = socialDraftSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      return await draftSocialPosts(parsed.data);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/social/posts/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = socialPostUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      let post = await withTenant(config.tenantId, (c) => updateSocialPost(c, config.tenantId, id, parsed.data, growthBaseUrl(req)));
      if (post.status === 'queued') {
        post = await publishSocialPostFlow(config.tenantId, id);
      }
      return { post };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/social/posts/:id/publish', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const post = await publishSocialPostFlow(config.tenantId, id);
      return { post };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/social/posts/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteSocialPost(c, config.tenantId, id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/sites', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = landingPageSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const page = await withTenant(config.tenantId, (c) => createLandingPage(c, config.tenantId, parsed.data, user.id));
      return reply.code(201).send({ page });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/sites/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = landingPageUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const page = await withTenant(config.tenantId, (c) => updateLandingPage(c, config.tenantId, id, parsed.data));
      return { page };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/sites/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteLandingPage(c, config.tenantId, id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/payments', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = paymentCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const payment = await withTenant(config.tenantId, (c) => createPaymentRequest(c, config.tenantId, parsed.data, user.id, req.ip, growthBaseUrl(req)));
      if (parsed.data.create_checkout) {
        try {
          // Network call runs outside the database transaction.
          const session = await createStripeCheckoutSession(payment, config.tenantId, growthBaseUrl(req));
          const saved = await withTenant(config.tenantId, (c) => saveStripeCheckout(c, config.tenantId, payment.id, session.id, session.url));
          return reply.code(201).send({ payment: saved });
        } catch (e) {
          // Do not leave a payment row without the checkout the owner asked for.
          await withTenant(config.tenantId, (c) => deletePaymentRequest(c, config.tenantId, payment.id)).catch(() => {});
          throw e;
        }
      }
      return reply.code(201).send({ payment });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/payments/:id/sync', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const existing = await withTenant(config.tenantId, (c) => getPaymentRequest(c, config.tenantId, id));
      if (!existing) return reply.code(404).send({ error: 'not_found', message: 'Payment request not found.' });
      if (existing.status !== 'paid' && existing.stripe_session_id) {
        // Network call runs outside the database transaction.
        const paid = await fetchStripeSessionPaid(existing.stripe_session_id);
        if (paid) {
          const payment = await withTenant(config.tenantId, (c) => applyStripePaid(c, config.tenantId, id));
          return { payment };
        }
      }
      return { payment: existing };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/payments/:id/mark-paid', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const payment = await withTenant(config.tenantId, (c) => markPaymentPaid(c, config.tenantId, id, user.id, req.ip));
      return { payment };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/payments/:id/cancel', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const payment = await withTenant(config.tenantId, (c) => cancelPayment(c, config.tenantId, id));
      return { payment };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/reports/schedules', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = reportScheduleSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const schedule = await withTenant(config.tenantId, (c) => createReportSchedule(c, config.tenantId, parsed.data, user.id));
      return reply.code(201).send({ schedule });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/reports/schedules/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = reportScheduleUpdateInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const schedule = await withTenant(config.tenantId, (c) => updateReportSchedule(c, config.tenantId, id, parsed.data));
      return { schedule };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/reports/schedules/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteReportSchedule(c, config.tenantId, id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/reports/schedules/:id/send', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => sendReportSchedule(c, config.tenantId, id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/workflows/ai', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = workflowDraftSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      return await draftWorkflow(parsed.data);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/workflows', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = workflowSaveSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const workflow = await withTenant(config.tenantId, (c) => createWorkflow(c, config.tenantId, parsed.data, user.id));
      return reply.code(201).send({ workflow });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/workflows/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = workflowUpdateInputSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const workflow = await withTenant(config.tenantId, (c) => updateWorkflow(c, config.tenantId, id, parsed.data));
      return { workflow };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/workflows/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => deleteWorkflow(c, config.tenantId, id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/workflows/:id/run', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(config.tenantId, (c) => runWorkflowNow(c, config.tenantId, id, user.id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/inquiries/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const status = (req.body as { status?: string } | null)?.status;
    if (status !== 'open' && status !== 'done') return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(config.tenantId, (c) => updateInquiry(c, config.tenantId, id, status));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // ---------- static frontend ----------
  const indexFile = path.join(config.webDist, 'index.html');
  if (fs.existsSync(config.webDist)) {
    await app.register(fastifyStatic, {
      root: config.webDist,
      prefix: '/',
      index: false,
      wildcard: false,
      setHeaders(res, filePath) {
        // The service worker, manifest and app shell must refresh so updates reach installed apps.
        if (filePath.endsWith('sw.js') || filePath.endsWith('.webmanifest') || filePath.endsWith('index.html')) {
          res.header('Cache-Control', 'no-cache');
        }
      },
    });
  }
  app.get('/', async (_req, reply) => {
    if (!fs.existsSync(indexFile)) return reply.code(404).send({ error: 'not_found' });
    return reply.header('Cache-Control', 'no-cache').type('text/html').send(fs.readFileSync(indexFile));
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api/')) return reply.code(404).send({ error: 'not_found' });
    const indexFile = path.join(config.webDist, 'index.html');
    if (req.method === 'GET' && fs.existsSync(indexFile)) {
      return reply.type('text/html').send(fs.readFileSync(indexFile));
    }
    return reply.code(404).send({ error: 'not_found' });
  });

  app.setErrorHandler((err, req, reply) => {
    if (err instanceof DomainError) return reply.code(err.status).send({ error: err.code });
    if ((err as { statusCode?: number }).statusCode === 400) {
      return reply.code(400).send({ error: 'bad_request' });
    }
    req.log.error({ err }, 'unhandled error');
    return reply.code(500).send({ error: 'server_error' });
  });

  // Process due appointment reminders and queued phone alerts in the background while the server is awake.
  let alertTimer: NodeJS.Timeout | null = null;
  let pushTimer: NodeJS.Timeout | null = null;
  let automationTimer: NodeJS.Timeout | null = null;
  const scheduledBaseUrl = config.publicBaseUrl || process.env.RENDER_EXTERNAL_URL?.trim() || 'http://localhost:3000';
  app.addHook('onReady', async () => {
    automationTimer = setInterval(() => {
      withTenant(config.tenantId, async (c) => {
        await runScheduledAutomations(c, config.tenantId);
        try {
          await runDueReportSchedules(c, config.tenantId);
          await runEnabledWorkflows(c, config.tenantId);
          await runDueWorkflowEnrollments(c, config.tenantId);
          await processDueReviewRequests(c, config.tenantId, scheduledBaseUrl);
        } catch {
          // Growth suite jobs are best effort; prospecting automations must still run.
        }
      }).catch(() => {});
      // Social publish uses its own transactions so the webhook call never holds a database write lock.
      void processDueSocialPosts(config.tenantId).catch(() => {});
    }, 5 * 60_000);
    automationTimer.unref?.();
    alertTimer = setInterval(() => {
      withTenant(config.tenantId, async (c) => {
        await processDueAppointmentAlerts(c, config.tenantId);
        try {
          await syncJdiMissedTriggers(c, config.tenantId);
          await processDueJdiSends(c, config.tenantId);
        } catch {
          // JDI automation is best effort; appointment alerts must still run.
        }
      }).catch(() => {});
      void processCloudMediaJobs().catch(() => {});
    }, 60_000);
    alertTimer.unref?.();
    pushTimer = setInterval(() => {
      void flushPushOutbox().catch(() => {});
    }, 15_000);
    pushTimer.unref?.();
  });
  app.addHook('onClose', async () => {
    if (alertTimer) clearInterval(alertTimer);
    if (pushTimer) clearInterval(pushTimer);
    if (automationTimer) clearInterval(automationTimer);
  });

  return app;
}
