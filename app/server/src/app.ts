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
import { loginSchema, signupSchema, localeSchema, manualLeadSchema, leadInputSchema, noteSchema, brandingSchema, passwordChangeSchema, chatStartSchema, chatMessageSchema, inboxReplySchema, callLogSchema, aiAssistantSchema, aiCoachSchema, aiScoreSchema, coachScenarioGenSchema, coachScenarioSaveSchema, coachLineSchema, coachPlanSchema, inboxSuggestSchema, mediaVoiceCloneSchema, mediaVoiceImportSchema, mediaSpeechSchema, mediaWorkerClaimSchema, mediaWorkerCompleteSchema, mediaWorkerFailSchema, quickSpeechSchema, mediaAvatarSchema, mediaPhotoAvatarSchema, mediaProjectSchema, mediaProjectUpdateSchema, mediaScriptAssistSchema, kbDocumentSchema, kbUpdateSchema, kbFetchUrlSchema, aiStudySchema, aiLiveSchema, aiCaseSchema, voiceEventSchema, voiceAvailabilitySchema, voiceBookSchema,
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
  signalSourceUpdateSchema, signalSourceAddSchema, signalEventStatusSchema, signalEventBulkDismissSchema, signalOutreachSchema, signalWorkerClaimSchema, signalWorkerCompleteSchema,
} from './schemas.js';
import { approveSignalOutreach, cancelSignalOutreach } from './signalOutreach.js';
import { addBusinessDocument, deleteBusinessDocument, getBusinessDocumentData } from './businessDocuments.js';
import { getBusinessCaseFile } from './businessCaseFile.js';
import { saveAssessment } from './businessAssessment.js';
import {
  addSignalEventToBusiness, addSignalSource, bulkDismissSignalEvents, claimSignalRun, completeSignalRun, getSignalsOverview,
  removeSignalSource, requestSignalRun, signalWorkerAuthorized, updateSignalEventStatus, updateSignalSource,
} from './signals.js';
import {
  addBusinessMatchRequirement, chooseBusinessMatchCarrier, deleteBusinessMatch, saveBusinessMatch, updateBusinessMatchRequirement,
} from './businessMatch.js';
import { ingestBusinessAssessment } from './businessIntake.js';
import { prepareLeadImport, runLeadImportBatch, IMPORT_BATCH_SIZE, type ImportRowOutcome } from './leadImport.js';
import {
  addNote, bulkDismissLeads, bulkUpdateLeadLanguage, createLead, createReferral, getDashboard, getLeadDetail, listLeads, softDeleteLeads, updateLead,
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
  aiStatus, assistantAsk, assertCertificateGate, businessCoachBrief, caseReview, coachGateForLead, coachGateStatus, coachGenerateScenario, coachLineFeedback, coachObjectionDrill, coachPlan, coachProgress, coachReply, coachScorecards, coachSessionDetail, coachTeam, coachTeamMember, createCoachTask, deleteCoachScenario, deleteCoachTask,
  latestBusinessBrief, latestCoachPlan, listCoachCertifications, listCoachScenarios, listCoachTasks, listObjectionProgress, liveSuggest, saveCoachScenario, scoreCall, setCoachGate, setCoachScenarioShared, studioScript, studyAnswer, suggestReply, updateCoachTask,
} from './ai.js';
import { addDocument, deleteDocument, listDocuments, parseUploadedBase64, updateDocument } from './knowledge.js';
import { fetchUrlText } from './kbParsers.js';
import {
  archiveConfigItem, deleteDraftConfigItem, discardConfigDraft, duplicateConfigItem, getConfigItem, listConfigItems,
  listPublishedObjections, listPublishedScenarios, listPublishedScripts, loadCoachConfig, publishConfigDraft, rollbackConfig, saveConfigDraft,
} from './coachConfig.js';
import { testCoachConfig } from './coachConfigTest.js';
import {
  coachConfigArchiveSchema, coachConfigDraftSchema, coachConfigDuplicateSchema, coachConfigRollbackSchema, coachConfigTestSchema,
  coachShareSchema, objectionDrillSchema,
} from './schemas.js';
import {
  claimJob, completeJob, createAvatarVideoJob, createPhotoAvatar, createProject, createSpeechJob, createVoiceClone, deleteProject,
  failJob, getJob, getJobAudio, getMediaCatalog, importVoice, listJobs, listProjects, listVoices, mediaStatus, processCloudMediaJobs,
  updateProject, workerAuthorized,
} from './media.js';
import { createQuickSpeech, getQuickSpeech, speechStatus } from './speech.js';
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
  getGrowthSettings, getSocialConnectionFlow, processDueReviewRequests, processDueSocialPosts, publishSocialPostFlow, receptionistAnswerFlow, receptionistChatSchema, recordMissedCall,
  renderLandingHtml, renderPaymentHtml, reportScheduleSchema, reportScheduleUpdateInputSchema, reviewCreateSchema,
  reviewPageHtml, reviewSubmitSchema, reviewUpdateRequestSchema, runDueReportSchedules, runDueWorkflowEnrollments,
  runEnabledWorkflows, runWorkflowNow, saveStripeCheckout, sendReportSchedule, sendReviewRequest, socialDraftSchema,
  socialPostSchema, socialPostUpdateSchema, submitLandingPage, submitReview,
  suggestReviewReplyFlow, updateGrowthSettings, updateInquiry, updateLandingPage, updateReportSchedule, updateReviewRequest,
  updateSocialPost, updateWorkflow, workflowDraftSchema, workflowSaveSchema, workflowUpdateInputSchema,
  findTenantByLandingSlug, findTenantByPaymentToken, findTenantByReviewToken, resolveReceptionistTenant, resolveSocialWorkerTenant,
  enrollLeadInTriggerWorkflows, createProduct, deleteProduct, growthProductSchema, growthProductUpdateSchema, updateProduct,
} from './growth.js';
import {
  createGrowthForm, deleteGrowthForm, findTenantByFormSlug, formSubmitSchema, getPublicGrowthForm, growthFormSchema,
  growthFormUpdateSchema, renderGrowthFormHtml, submitGrowthForm, updateGrowthForm,
} from './growthForms.js';
import {
  PLAN_LIST, checkGrowthAccess, createTrialSubscription, getBilling, isPlanKey, listActiveGrowthTenants, setTenantPlan,
  type FeatureKey,
} from './billing.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

declare module 'fastify' {
  interface FastifyRequest {
    sessionUser?: SessionUser | null;
    tenantId?: string;
  }
}

/** Tenant for this request: the logged-in user's agency, or the platform agency for public routes. */
function tenantIdOf(req: FastifyRequest): string {
  return req.tenantId ?? config.tenantId;
}

function csrfMatches(expected: string, actual: string): boolean {
  if (!expected || !actual) return false;
  const a = Buffer.from(expected);
  const b = Buffer.from(actual);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

/** Plan features required by a Growth route. Empty means the subscription must only be active. */
function growthFeatureFor(_method: string, path: string): FeatureKey | FeatureKey[] | undefined {
  if (path === '/api/growth/overview' || path === '/api/growth/settings') return undefined;
  if (path.startsWith('/api/growth/reviews/') && path.endsWith('/ai-reply')) return ['reviews', 'ai'];
  if (path.startsWith('/api/growth/reviews')) return 'reviews';
  if (path === '/api/growth/social/ai-draft') return ['social', 'ai'];
  if (path.startsWith('/api/growth/social')) return 'social';
  if (path.startsWith('/api/growth/sites')) return 'sites';
  if (path.startsWith('/api/growth/forms')) return 'sites';
  if (path.startsWith('/api/growth/products')) return 'payments';
  if (path.startsWith('/api/growth/payments')) return 'payments';
  if (path.startsWith('/api/growth/reports')) return 'reports';
  if (path.startsWith('/api/growth/workflows/ai')) return ['workflows', 'ai'];
  if (path.startsWith('/api/growth/workflows')) return 'workflows';
  if (path.startsWith('/api/growth/inquiries')) return 'receptionist';
  return undefined;
}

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
  return req.sessionUser ?? null;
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

/** Resolve an active API key to its agency and lead source. Works for any ingest or booking key. */
async function findApiKey(client: Db, apiKey: string): Promise<{ source_key: string; tenant_id: string } | null> {
  const keyHash = crypto.createHash('sha256').update(apiKey).digest('hex');
  const keyRow = await client.query(
    `select ls.source_key, k.tenant_id
       from api_keys k join lead_sources ls on ls.id = k.lead_source_id and ls.tenant_id = k.tenant_id
      where k.key_hash = $1 and k.revoked_at is null limit 1`,
    [keyHash],
  );
  return (keyRow.rows[0] as { source_key: string; tenant_id: string } | undefined) ?? null;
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

  // Resolve the session once per API request and set the agency for tenant-scoped queries.
  app.addHook('preHandler', async (req, reply) => {
    if (!req.url.startsWith('/api/')) return;
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) {
      try {
        const user = await getUserBySession(pool, hashToken(token));
        if (user) {
          req.sessionUser = user;
          req.tenantId = user.tenant_id;
        }
      } catch {
        // Treat a bad session lookup as signed out.
      }
    }
    const path = req.url.split('?')[0];
    const isGrowth = path.startsWith('/api/growth/');
    const isBillingWrite = path.startsWith('/api/billing/') && !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (!isGrowth && !isBillingWrite) return;
    const user = req.sessionUser;
    if (!user) return; // The route returns 401.
    const isWrite = !['GET', 'HEAD', 'OPTIONS'].includes(req.method);
    if (isGrowth && isWrite) {
      // CSRF protection for cookie-authenticated Growth writes: the header must match the session token.
      const csrf = String(req.headers['x-csrf-token'] ?? '');
      if (!csrfMatches(String(user.csrf_token ?? ''), csrf)) {
        return reply.code(403).send({ error: 'csrf_invalid', message: 'Refresh the page and try again.' });
      }
    }
    if (isGrowth) {
      const feature = growthFeatureFor(req.method, path);
      const gate = await withTenant(user.tenant_id, (c) => checkGrowthAccess(c, user.tenant_id, feature));
      if (!gate.ok) {
        return reply.code(gate.status ?? 402).send({ error: gate.error, message: gate.message, billing: gate.billing });
      }
    } else {
      const csrf = String(req.headers['x-csrf-token'] ?? '');
      if (!csrfMatches(String(user.csrf_token ?? ''), csrf)) {
        return reply.code(403).send({ error: 'csrf_invalid', message: 'Refresh the page and try again.' });
      }
    }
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
  app.get('/api/branding', async (req, reply) => {
    reply.header('Cache-Control', 'no-cache');
    return withTenant(tenantIdOf(req), (c) => getBranding(c, tenantIdOf(req)));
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
      // Email is the login name across all agencies. Reject duplicates until they are fixed.
      const { rows } = await client.query(
        `select id, tenant_id, email, full_name, role, locale, can_delete_leads, password_hash
           from users where email_normalized = $1 and is_active = 1 order by created_at asc limit 2`,
        [emailNorm],
      );
      if (rows.length === 0) return null;
      if (rows.length > 1) return { ambiguous: true as const };
      const user = rows[0];
      const ok = await verifyPassword(parsed.data.password, user.password_hash);
      if (!ok) return null;
      const session = await createSession(client, String(user.tenant_id), String(user.id), {
        ip: req.ip,
        userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
      });
      return {
        ambiguous: false as const,
        user: publicUser(user as { id: string; email: string; full_name: string; role: string; locale: string; can_delete_leads?: number | boolean }),
        ...session,
      };
    });

    if (!result) return reply.code(401).send({ error: 'invalid_credentials' });
    if (result.ambiguous) {
      return reply.code(409).send({ error: 'ambiguous_account', message: 'More than one agency uses this email. Contact support to fix the account.' });
    }
    clearLoginAttempts(throttleKey);
    reply.setCookie(SESSION_COOKIE, result.token, cookieOptions(req));
    return { user: result.user, csrf_token: result.csrfToken };
  });

  // Self-service signup: creates a new agency, its owner account and a 14-day trial.
  app.post('/api/auth/signup', async (req, reply) => {
    const parsed = signupSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(422).send({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'Check the form.' });
    }
    const signupKey = `signup|${req.ip ?? 'unknown'}`;
    if (!throttleLogin(signupKey)) return reply.code(429).send({ error: 'too_many_attempts' });
    const emailNorm = parsed.data.email.toLowerCase();
    try {
      const result = await withTenant(config.tenantId, async (client) => {
        const existing = await client.query('select id from users where email_normalized = $1 limit 1', [emailNorm]);
        if (existing.rows[0]) return null;
        const tenantId = crypto.randomUUID();
        const userId = crypto.randomUUID();
        const now = new Date().toISOString();
        const hash = await hashPassword(parsed.data.password);
        await client.query(
          `insert into tenants (id, name, brand_name, default_locale, created_at) values ($1, $2, $2, 'en', $3)`,
          [tenantId, parsed.data.agency_name, now],
        );
        await client.query(
          `insert into users (id, tenant_id, email, email_normalized, password_hash, full_name, role, locale, created_at, updated_at)
           values ($1, $2, $3, $4, $5, $6, 'owner', 'en', $7, $7)`,
          [userId, tenantId, parsed.data.email, emailNorm, hash, parsed.data.full_name, now],
        );
        await client.query(
          "insert into lead_sources (id, tenant_id, source_key, label, channel) values ($1, $2, 'manual', 'Manual', 'manual')",
          [crypto.randomUUID(), tenantId],
        );
        await client.query('insert into growth_settings (tenant_id) values ($1) on conflict (tenant_id) do nothing', [tenantId]);
        const billing = await createTrialSubscription(client, tenantId, parsed.data.plan);
        const session = await createSession(client, tenantId, userId, {
          ip: req.ip,
          userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        });
        await client.query(
          `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
           values ($1, 'user', $2, 'auth.signup', 'tenant', $1, $3, $4)`,
          [tenantId, userId, JSON.stringify({ plan: parsed.data.plan, agency: parsed.data.agency_name }), req.ip ?? null],
        );
        return {
          user: publicUser({ id: userId, email: parsed.data.email, full_name: parsed.data.full_name, role: 'owner', locale: 'en', can_delete_leads: true }),
          ...session,
          billing,
        };
      });
      if (!result) {
        return reply.code(409).send({ error: 'email_in_use', message: 'This email already has an account. Log in instead.' });
      }
      clearLoginAttempts(signupKey);
      reply.setCookie(SESSION_COOKIE, result.token, cookieOptions(req));
      return reply.code(201).send({ user: result.user, csrf_token: result.csrfToken, billing: result.billing });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/auth/logout', async (req, reply) => {
    const token = req.cookies?.[SESSION_COOKIE];
    if (token) {
      await withTenant(tenantIdOf(req), (c) => deleteSession(c, hashToken(token)));
    }
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });

  app.get('/api/auth/me', async (req, reply) => {
    const user = await currentUser(req);
    if (!user) return reply.code(401).send({ error: 'unauthorized' });
    return {
      user: publicUser(user),
      csrf_token: user.csrf_token ?? '',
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
    return withTenant(tenantIdOf(req), async (c) => {
      const { rows } = await c.query(
        `select id, email, full_name, role, is_active, can_delete_leads, created_at
           from users where tenant_id = $1
          order by case role when 'owner' then 0 when 'admin' then 1 else 2 end, created_at asc`,
        [tenantIdOf(req)],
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
      const created = await withTenant(tenantIdOf(req), async (c) => {
        const exists = await c.query('select id from users where tenant_id = $1 and email_normalized = $2 limit 1', [tenantIdOf(req), emailNorm]);
        if (exists.rows.length > 0) return null;
        const id = crypto.randomUUID();
        const hash = await hashPassword(parsed.data.password);
        const canDelete = parsed.data.role === 'agent' && parsed.data.can_delete_leads ? 1 : 0;
        await c.query(
          `insert into users (id, tenant_id, email, email_normalized, password_hash, full_name, role, can_delete_leads)
           values ($1, $2, $3, $4, $5, $6, $7, $8)`,
          [id, tenantIdOf(req), parsed.data.email, emailNorm, hash, parsed.data.full_name, parsed.data.role, canDelete],
        );
        await c.query(
          `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, after, ip)
           values ($1, 'user', $2, 'user.created', 'user', $3, $4, $5)`,
          [tenantIdOf(req), user.id, id, JSON.stringify({ email: parsed.data.email, role: parsed.data.role, can_delete_leads: Boolean(canDelete) }), req.ip ?? null],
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
    const result = await withTenant(tenantIdOf(req), async (c) => {
      const cur = await c.query('select id, role, can_delete_leads, is_active from users where id = $1 and tenant_id = $2 limit 1', [id, tenantIdOf(req)]);
      const target = cur.rows[0] as { id: string; role: string; can_delete_leads: number; is_active: number } | undefined;
      if (!target) return { status: 404, error: 'not_found' } as const;
      if (target.role === 'owner') return { status: 403, error: 'forbidden' } as const;
      if (parsed.data.is_active === false && target.id === user.id) return { status: 422, error: 'cannot_disable_self' } as const;
      const nextCanDelete = parsed.data.can_delete_leads === undefined ? target.can_delete_leads : parsed.data.can_delete_leads ? 1 : 0;
      const nextActive = parsed.data.is_active === undefined ? target.is_active : parsed.data.is_active ? 1 : 0;
      await c.query(
        'update users set can_delete_leads = $1, is_active = $2, updated_at = $3 where id = $4 and tenant_id = $5',
        [nextCanDelete, nextActive, new Date().toISOString(), id, tenantIdOf(req)],
      );
      await c.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
         values ($1, 'user', $2, 'user.updated', 'user', $3, $4, $5, $6)`,
        [
          tenantIdOf(req), user.id, id,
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
    await withTenant(tenantIdOf(req), (c) =>
      c.query('update users set locale = $1 where id = $2 and tenant_id = $3', [parsed.data.locale, user.id, tenantIdOf(req)]),
    );
    return { ok: true, locale: parsed.data.locale };
  });

  app.post('/api/auth/password', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = passwordChangeSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const changed = await withTenant(tenantIdOf(req), async (client) => {
      const { rows } = await client.query(
        'select password_hash from users where id = $1 and tenant_id = $2',
        [user.id, tenantIdOf(req)],
      );
      if (!rows[0]) return false;
      if (!(await verifyPassword(parsed.data.current_password, rows[0].password_hash))) return false;
      await client.query('update users set password_hash = $1 where id = $2 and tenant_id = $3', [
        await hashPassword(parsed.data.new_password),
        user.id,
        tenantIdOf(req),
      ]);
      await client.query(
        `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, ip)
         values ($1, 'user', $2, 'user.password_changed', 'user', $2, $3)`,
        [tenantIdOf(req), user.id, req.ip],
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
      const keyRow = await findApiKey(client, apiKey);
      if (!keyRow) return { authError: true as const };
      const tid = keyRow.tenant_id;

      const owner = await client.query(
        "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
        [tid],
      );
      const r = await createLead(client, tid, parsed.data, {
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
        const keyRow = await findApiKey(client, apiKey);
        if (!keyRow) return { authError: true as const };
        const tid = keyRow.tenant_id;
        const owner = await client.query(
          "select id from users where role = 'owner' and is_active = 1 and tenant_id = $1 order by created_at asc limit 1",
          [tid],
        );
        const r = await ingestBusinessAssessment(client, tid, parsed.data, {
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
        const keyRow = await findApiKey(client, apiKey);
        if (!keyRow) return { authError: true as const };
        const r = await ingestBooking(client, keyRow.tenant_id, req.body, {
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

  app.get('/api/v1/chat/config', async (req, reply) => {
    setChatCors(reply);
    const b = await withTenant(tenantIdOf(req), (c) => getBranding(c, tenantIdOf(req)));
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
      const result = await withTenant(tenantIdOf(req), (c) =>
        startChat(c, tenantIdOf(req), parsed.data, {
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
      return await withTenant(tenantIdOf(req), (c) => visitorMessages(c, tenantIdOf(req), token, after));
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
      const message = await withTenant(tenantIdOf(req), (c) => visitorSend(c, tenantIdOf(req), token, parsed.data.body));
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
    const rows = await withTenant(tenantIdOf(req), (c) => listConversations(c, tenantIdOf(req)));
    return { conversations: rows };
  });

  app.get('/api/inbox/conversations/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const result = await withTenant(tenantIdOf(req), (c) => getConversation(c, tenantIdOf(req), id));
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
      const message = await withTenant(tenantIdOf(req), (c) =>
        agentReply(c, tenantIdOf(req), id, parsed.data.body, user.id, req.ip),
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
    const leads = await withTenant(tenantIdOf(req), (c) => callList(c, tenantIdOf(req)));
    return { leads };
  });

  app.get('/api/calls/history', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const calls = await withTenant(tenantIdOf(req), (c) => callHistory(c, tenantIdOf(req)));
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
      const call = await withTenant(tenantIdOf(req), (c) =>
        logCall(c, tenantIdOf(req), id, parsed.data, user.id, req.ip),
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
    const calls = await withTenant(tenantIdOf(req), (c) => listVoiceCalls(c, tenantIdOf(req)));
    return { calls };
  });

  app.post('/api/voice/events', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const parsed = voiceEventSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => ingestVoiceEvent(c, tenantIdOf(req), parsed.data, { ip: req.ip }));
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
      return await withTenant(tenantIdOf(req), (c) => voiceAvailability(c, tenantIdOf(req), parsed.data));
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
      const result = await withTenant(tenantIdOf(req), (c) =>
        voiceBook(c, tenantIdOf(req), parsed.data, {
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
    return withTenant(tenantIdOf(req), (c) => dialerStatus(c, tenantIdOf(req)));
  });

  app.get('/api/dialer/jobs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const jobs = await withTenant(tenantIdOf(req), (c) => listDialerJobs(c, tenantIdOf(req)));
    return { jobs };
  });

  app.post('/api/dialer/queue', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!voiceStatus().webhook_configured) return reply.code(503).send({ error: 'voice_not_configured' });
    const parsed = dialerQueueSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => queueDialerJobs(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => cancelDialerJob(c, tenantIdOf(req), id, user.id, req.ip));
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
    const status = await withTenant(tenantIdOf(req), (c) => setDialerPaused(c, tenantIdOf(req), parsed.data, user.id, req.ip));
    return { status };
  });

  app.post('/api/dialer/claim', async (req, reply) => {
    if (!voiceGate(req, reply)) return;
    const parsed = dialerClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(tenantIdOf(req), (c) =>
      claimDialerJob(c, tenantIdOf(req), parsed.data.worker_id || 'agent'),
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
      return await withTenant(tenantIdOf(req), (c) => completeDialerJob(c, tenantIdOf(req), id, parsed.data));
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
      return await withTenant(tenantIdOf(req), (c) => updateLeadContact(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      const result = await withTenant(tenantIdOf(req), (c) => sendLeadEmail(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Signals & Outbound (Business Protection, phase 0) ----------
  // Sources are off until the owner turns them on. Public records only.
  app.get('/api/signals/overview', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getSignalsOverview(c, tenantIdOf(req)));
  });

  app.post('/api/signals/sources', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = signalSourceAddSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), async (c) => ({
        source: await addSignalSource(c, tenantIdOf(req), parsed.data.key, user.id, req.ip ?? null),
      }));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.delete('/api/signals/sources/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    try {
      return await withTenant(tenantIdOf(req), (c) => removeSignalSource(c, tenantIdOf(req), key, user.id, req.ip ?? null));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.patch('/api/signals/sources/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    const parsed = signalSourceUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), async (c) => ({
        source: await updateSignalSource(c, tenantIdOf(req), key, parsed.data, user.id, req.ip ?? null),
      }));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/signals/sources/:key/run', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    try {
      return await withTenant(tenantIdOf(req), async (c) => ({
        source: await requestSignalRun(c, tenantIdOf(req), key, user.id, req.ip ?? null),
      }));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/signals/events/bulk-dismiss', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = signalEventBulkDismissSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(tenantIdOf(req), (c) =>
      bulkDismissSignalEvents(c, tenantIdOf(req), parsed.data.event_ids, user.id, req.ip ?? null),
    );
  });

  app.patch('/api/signals/events/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = signalEventStatusSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), async (c) => ({
        event: await updateSignalEventStatus(c, tenantIdOf(req), id, parsed.data.status, user.id, req.ip ?? null),
      }));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/signals/events/:id/outreach', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = signalOutreachSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const outreach = await withTenant(tenantIdOf(req), (c) =>
        approveSignalOutreach(c, tenantIdOf(req), id, parsed.data, user.id, req.ip ?? null),
      );
      return reply.code(201).send({ outreach });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/signals/outreach/:id/cancel', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const outreach = await withTenant(tenantIdOf(req), (c) =>
        cancelSignalOutreach(c, tenantIdOf(req), id, user.id, req.ip ?? null),
      );
      return { outreach };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/signals/events/:id/add-business', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(tenantIdOf(req), (c) => addSignalEventToBusiness(c, tenantIdOf(req), id, user.id, req.ip ?? null));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // Signal worker routes (x-signal-token), no user login.
  const signalGate = (req: FastifyRequest, reply: FastifyReply): boolean => {
    const header = req.headers['x-signal-token'];
    const token = typeof header === 'string' && header.trim() ? header.trim() : null;
    if (!process.env.SIGNAL_WORKER_TOKEN?.trim()) {
      reply.code(503).send({ error: 'signals_not_configured' });
      return false;
    }
    if (!signalWorkerAuthorized(token)) {
      reply.code(401).send({ error: 'signal_worker_unauthorized' });
      return false;
    }
    return true;
  };

  const signalTenantOf = async (tenantId?: string): Promise<string> => {
    const id = tenantId && UUID_RE.test(tenantId) ? tenantId : config.tenantId;
    const row = await pool.query('select id from tenants where id = $1 limit 1', [id]);
    if (!row.rows[0]) throw new DomainError('tenant_not_found', 422, 'Tenant not found.');
    return id;
  };

  app.post('/api/signals/worker/claim', async (req, reply) => {
    if (!signalGate(req, reply)) return;
    const parsed = signalWorkerClaimSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const tenant = await signalTenantOf(parsed.data.tenant_id);
      return await withTenant(tenant, (c) => claimSignalRun(c, tenant, parsed.data.worker_id || 'signal-worker'));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/signals/worker/runs/:id/complete', { bodyLimit: 5 * 1024 * 1024 }, async (req, reply) => {
    if (!signalGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = signalWorkerCompleteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const tenant = await signalTenantOf(parsed.data.tenant_id);
      return await withTenant(tenant, (c) => completeSignalRun(c, tenant, id, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 7: self-hosted email warm-up and email blasts ----------
  app.get('/api/email/overview', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getEmailOverview(c, tenantIdOf(req)));
  });

  app.get('/api/email/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getEmailSettings(c, tenantIdOf(req)));
  });

  app.patch('/api/email/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = emailSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => updateEmailSettings(c, tenantIdOf(req), parsed.data, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/email/mailboxes', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const mailboxes = await withTenant(tenantIdOf(req), (c) => listEmailMailboxes(c, tenantIdOf(req)));
    return { mailboxes };
  });

  app.post('/api/email/mailboxes', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = emailMailboxSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const mailbox = await withTenant(tenantIdOf(req), (c) => addEmailMailbox(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const mailbox = await withTenant(tenantIdOf(req), (c) => updateEmailMailbox(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => deleteEmailMailbox(c, tenantIdOf(req), id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/email/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const campaigns = await withTenant(tenantIdOf(req), (c) => listEmailCampaigns(c, tenantIdOf(req)));
    return { campaigns };
  });

  app.post('/api/email/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = emailCampaignSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => createEmailCampaign(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => cancelEmailCampaign(c, tenantIdOf(req), id, user.id, req.ip));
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
    const result = await withTenant(tenantIdOf(req), (c) => claimEmailJob(c, tenantIdOf(req), parsed.data.worker_id || 'worker'));
    return result;
  });

  app.post('/api/email/worker/jobs/:id/complete', async (req, reply) => {
    if (!emailGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = emailWorkerCompleteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => completeEmailJob(c, tenantIdOf(req), id, parsed.data));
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
      return await withTenant(tenantIdOf(req), (c) => recordEmailEvent(c, tenantIdOf(req), parsed.data));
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
    const email = await withTenant(tenantIdOf(req), (c) => unsubscribeByToken(c, tenantIdOf(req), token));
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
    return withTenant(tenantIdOf(req), (c) => getReports(c, tenantIdOf(req)));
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
      const result = await withTenant(tenantIdOf(req), (c) => assistantAsk(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      return await coachReply(pool, tenantIdOf(req), parsed.data);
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
      return await scoreCall(parsed.data, pool, tenantIdOf(req), user.id, req.ip);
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
      return await caseReview(pool, tenantIdOf(req), parsed.data, user.id, req.ip);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.get('/api/coach/progress', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await coachProgress(pool, tenantIdOf(req), user.id);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/certifications', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const certifications = await withTenant(tenantIdOf(req), (c) => listCoachCertifications(c, tenantIdOf(req), user.id));
    return { certifications };
  });

  app.get('/api/coach/team', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), (c) => coachTeam(c, tenantIdOf(req)));
  });

  app.get('/api/coach/team/:userId', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { userId } = req.params as { userId: string };
    if (!UUID_RE.test(userId)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(tenantIdOf(req), (c) => coachTeamMember(c, tenantIdOf(req), userId));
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
    const tasks = await withTenant(tenantIdOf(req), (c) =>
      listCoachTasks(c, tenantIdOf(req), wantAll ? {} : { assignedTo: user.id }),
    );
    return tasks;
  });

  app.post('/api/coach/tasks', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = coachTaskCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const task = await withTenant(tenantIdOf(req), (c) => createCoachTask(c, tenantIdOf(req), user.id, parsed.data, req.ip));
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
      const task = await withTenant(tenantIdOf(req), (c) =>
        updateCoachTask(c, tenantIdOf(req), { id: user.id, role: user.role }, id, parsed.data, req.ip),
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
      return await withTenant(tenantIdOf(req), (c) => deleteCoachTask(c, tenantIdOf(req), user.id, id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/scorecards', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), (c) => coachScorecards(c, tenantIdOf(req)));
  });

  app.get('/api/coach/gate', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), (c) => coachGateStatus(c, tenantIdOf(req), user.id, user.role));
  });

  app.put('/api/coach/gate', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = coachGateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    const settings = await withTenant(tenantIdOf(req), (c) => setCoachGate(c, tenantIdOf(req), user.id, parsed.data, req.ip));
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
      const brief = await withTenant(tenantIdOf(req), (c) => businessCoachBrief(c, tenantIdOf(req), user.id, parsed.data, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => coachGenerateScenario(parsed.data, c, tenantIdOf(req), user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/scenarios', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const scenarios = await withTenant(tenantIdOf(req), (c) => listCoachScenarios(c, tenantIdOf(req), user.id));
    return { scenarios };
  });

  app.post('/api/coach/scenarios', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = coachScenarioSaveSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const scenario = await withTenant(tenantIdOf(req), (c) => saveCoachScenario(c, tenantIdOf(req), user.id, parsed.data, req.ip));
      return reply.code(201).send({ scenario });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // Admin: share a saved scenario with all agents, or stop sharing.
  app.post('/api/coach/scenarios/:id/share', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = coachShareSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) =>
        setCoachScenarioShared(c, tenantIdOf(req), user.id, id, parsed.data.shared, req.ip),
      );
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
      return await withTenant(tenantIdOf(req), (c) => deleteCoachScenario(c, tenantIdOf(req), user.id, id, req.ip));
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
      const cfg = await withTenant(tenantIdOf(req), (c) => loadCoachConfig(c, tenantIdOf(req)));
      return await coachLineFeedback(parsed.data, cfg);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/coach/plan', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const plan = await withTenant(tenantIdOf(req), (c) => latestCoachPlan(c, tenantIdOf(req), user.id));
    return { plan };
  });

  app.get('/api/coach/sessions/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      const session = await withTenant(tenantIdOf(req), (c) => coachSessionDetail(c, tenantIdOf(req), user.id, id));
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
      return await withTenant(tenantIdOf(req), (c) => coachPlan(c, tenantIdOf(req), user.id, parsed.data, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // ---------- AI Coach control center: editable prompts, scenarios, scripts, rubric and compliance rules ----------
  app.get('/api/coach/control/items', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), (c) => listConfigItems(c, tenantIdOf(req)));
  });

  app.get('/api/coach/control/items/:kind/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    try {
      return await withTenant(tenantIdOf(req), (c) => getConfigItem(c, tenantIdOf(req), kind, key));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.put('/api/coach/control/items/:kind/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    const parsed = coachConfigDraftSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => saveConfigDraft(c, tenantIdOf(req), user.id, kind, key, parsed.data, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/control/items/:kind/:key/publish', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    try {
      return await withTenant(tenantIdOf(req), (c) => publishConfigDraft(c, tenantIdOf(req), user.id, kind, key, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/control/items/:kind/:key/rollback', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    const parsed = coachConfigRollbackSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => rollbackConfig(c, tenantIdOf(req), user.id, kind, key, parsed.data.version, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/control/items/:kind/:key/duplicate', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    const parsed = coachConfigDuplicateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const detail = await withTenant(tenantIdOf(req), (c) =>
        duplicateConfigItem(c, tenantIdOf(req), user.id, kind, key, parsed.data.new_key, parsed.data.title ?? null, req.ip),
      );
      return reply.code(201).send(detail);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/control/items/:kind/:key/archive', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    const parsed = coachConfigArchiveSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => archiveConfigItem(c, tenantIdOf(req), user.id, kind, key, parsed.data.archived, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.delete('/api/coach/control/items/:kind/:key/draft', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    try {
      return await withTenant(tenantIdOf(req), (c) => discardConfigDraft(c, tenantIdOf(req), user.id, kind, key, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.delete('/api/coach/control/items/:kind/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { kind, key } = req.params as { kind: string; key: string };
    try {
      return await withTenant(tenantIdOf(req), (c) => deleteDraftConfigItem(c, tenantIdOf(req), user.id, kind, key, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.post('/api/coach/control/test', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = coachConfigTestSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => testCoachConfig(c, tenantIdOf(req), parsed.data, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // Published scenarios for the role-play picker and published scripts for all agents.
  app.get('/api/coach/scenarios/published', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), (c) => listPublishedScenarios(c, tenantIdOf(req)));
  });

  app.get('/api/coach/scripts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), (c) => listPublishedScripts(c, tenantIdOf(req)));
  });

  // Objection trainer: published objections and interactive drill.
  app.get('/api/coach/objections', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return await withTenant(tenantIdOf(req), async (c) => {
      const list = await listPublishedObjections(c, tenantIdOf(req));
      const progress = await listObjectionProgress(c, tenantIdOf(req), user.id);
      return { ...list, passed: progress.passed };
    });
  });

  app.post('/api/coach/objections/drill', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    if (!aiAllowed(user.id)) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = objectionDrillSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => coachObjectionDrill(c, tenantIdOf(req), user.id, parsed.data));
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
      const result = await withTenant(tenantIdOf(req), (c) => suggestReply(c, tenantIdOf(req), id, parsed.data.model ?? null));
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
    return withTenant(tenantIdOf(req), (c) => listDocuments(c, tenantIdOf(req)));
  });

  app.post('/api/kb/documents', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = kbDocumentSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    const input = parsed.data;
    try {
      if (input.file_base64 && input.file_name) {
        const fileName = input.file_name;
        const file = parseUploadedBase64(fileName, input.file_base64);
        const title = (input.title?.trim() || fileName.replace(/\.[^.]+$/, '')).slice(0, 160);
        if (!title) return reply.code(422).send({ error: 'validation_error', message: 'Give the document a title.' });
        const doc = await withTenant(tenantIdOf(req), (c) =>
          addDocument(c, tenantIdOf(req), {
            title,
            source: input.source?.trim() || null,
            category: input.category ?? null,
            expiry_date: input.expiry_date ?? null,
            text: file.text,
            pages: file.pages,
            source_type: 'file',
            file_name: fileName.slice(0, 160),
          }, user.id, req.ip),
        );
        return reply.code(201).send({ document: doc });
      }
      const title = (input.title ?? '').trim();
      if (!title) return reply.code(422).send({ error: 'validation_error', message: 'Give the document a title.' });
      const doc = await withTenant(tenantIdOf(req), (c) =>
        addDocument(c, tenantIdOf(req), {
          title,
          source: input.source?.trim() || null,
          category: input.category ?? null,
          expiry_date: input.expiry_date ?? null,
          text: input.text ?? '',
          source_type: 'text',
        }, user.id, req.ip),
      );
      return reply.code(201).send({ document: doc });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // Admin: fetch a public web page and add its text to the library.
  app.post('/api/kb/fetch-url', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = kbFetchUrlSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    const input = parsed.data;
    try {
      const page = await fetchUrlText(input.url);
      const u = new URL(page.finalUrl);
      const title = (input.title?.trim() || page.title || u.hostname).slice(0, 160);
      const doc = await withTenant(tenantIdOf(req), (c) =>
        addDocument(c, tenantIdOf(req), {
          title,
          source: input.source?.trim() || page.finalUrl,
          category: input.category ?? null,
          expiry_date: input.expiry_date ?? null,
          text: page.text,
          source_type: 'url',
          url: page.finalUrl,
        }, user.id, req.ip),
      );
      return reply.code(201).send({ document: doc });
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      return reply.code(422).send({ error: 'fetch_failed', message: e instanceof Error ? e.message : 'Could not fetch that page.' });
    }
  });

  // Admin: edit details or replace the content (a replacement bumps the version).
  app.put('/api/kb/documents/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = kbUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    const input = parsed.data;
    try {
      let text: string | undefined;
      let pages: string[] | undefined;
      let sourceType: 'text' | 'file' | 'crm' | null | undefined = input.source_type;
      if (input.file_base64 && input.file_name) {
        const file = parseUploadedBase64(input.file_name, input.file_base64);
        text = file.text;
        pages = file.pages;
        sourceType = 'file';
      } else if (input.text !== undefined && input.text !== null) {
        text = input.text;
      }
      const doc = await withTenant(tenantIdOf(req), (c) =>
        updateDocument(c, tenantIdOf(req), id, {
          title: input.title,
          source: input.source,
          category: input.category,
          expiry_date: input.expiry_date,
          text,
          pages,
          source_type: sourceType ?? null,
          file_name: input.file_name,
        }, user.id, req.ip),
      );
      return { document: doc };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.delete('/api/kb/documents/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(tenantIdOf(req), (c) => deleteDocument(c, tenantIdOf(req), id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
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
      return await studyAnswer(pool, tenantIdOf(req), parsed.data, user.id, req.ip);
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
      return await liveSuggest(pool, tenantIdOf(req), parsed.data, user.id, req.ip);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Phase 3: Media Studio (voice clone, speech, job queue, provider router) ----------
  app.get('/api/media/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => mediaStatus(c, tenantIdOf(req)));
  });

  app.get('/api/media/voices', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const voices = await withTenant(tenantIdOf(req), (c) => listVoices(c, tenantIdOf(req)));
    return { voices };
  });

  app.post('/api/media/voices', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaVoiceCloneSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => createVoiceClone(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const result = await withTenant(tenantIdOf(req), (c) => importVoice(c, tenantIdOf(req), parsed.data, user.id, req.ip));
      return reply.code(201).send(result);
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/media/catalog', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getMediaCatalog(c, tenantIdOf(req)));
  });

  app.post('/api/media/avatars/photo', { bodyLimit: 12 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaPhotoAvatarSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => createPhotoAvatar(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
    const projects = await withTenant(tenantIdOf(req), (c) => listProjects(c, tenantIdOf(req)));
    return { projects };
  });

  app.post('/api/media/projects', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaProjectSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => createProject(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const result = await withTenant(tenantIdOf(req), (c) => updateProject(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => deleteProject(c, tenantIdOf(req), id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/media/jobs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const jobs = await withTenant(tenantIdOf(req), (c) => listJobs(c, tenantIdOf(req)));
    return { jobs };
  });

  app.post('/api/media/jobs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = mediaSpeechSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) => createSpeechJob(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => getJob(c, tenantIdOf(req), id));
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
      const result = await withTenant(tenantIdOf(req), (c) => createAvatarVideoJob(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const media = await withTenant(tenantIdOf(req), (c) => getJobAudio(c, tenantIdOf(req), id));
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

  // Quick speech for AI Coach read-aloud and the live voice call.
  app.get('/api/speech/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return speechStatus();
  });

  app.post('/api/speech', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = quickSpeechSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => createQuickSpeech(c, tenantIdOf(req), parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  app.get('/api/speech/:id', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(tenantIdOf(req), (c) => getQuickSpeech(c, tenantIdOf(req), id));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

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
    const rows = await withTenant(tenantIdOf(req), (c) =>
      listLeads(c, { tab: q.tab, q: q.q, sort: q.sort, language: q.language, business: q.business }, tenantIdOf(req)),
    );
    return { leads: rows };
  });

  // ---------- bookings ----------
  app.get('/api/bookings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const rows = await withTenant(tenantIdOf(req), (c) => listBookings(c, tenantIdOf(req)));
    return { bookings: rows };
  });

  // ---------- Appointment alerts and missed appointments ----------
  app.get('/api/appointments/alerts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), async (c) => {
      await processDueAppointmentAlerts(c, tenantIdOf(req));
      const popups = await listAppointmentAlertPopups(c, tenantIdOf(req));
      const recent = await listRecentAppointmentAlerts(c, tenantIdOf(req));
      return { popups, recent };
    });
  });

  app.post('/api/appointments/alerts/:id/ack', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const ok = await withTenant(tenantIdOf(req), (c) => acknowledgeAppointmentAlert(c, tenantIdOf(req), id));
    if (!ok) return reply.code(404).send({ error: 'not_found' });
    return { ok: true };
  });

  app.get('/api/appointments/missed', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const missed = await withTenant(tenantIdOf(req), async (c) => {
      try {
        await syncJdiMissedTriggers(c, tenantIdOf(req));
        await processDueJdiSends(c, tenantIdOf(req));
      } catch {
        // JDI automation is best effort; missed appointments list must still load.
      }
      return listMissedAppointments(c, tenantIdOf(req));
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
    const events = await withTenant(tenantIdOf(req), (c) =>
      listCalendarEvents(c, tenantIdOf(req), fromDate.toISOString(), toDate.toISOString()),
    );
    return { events };
  });

  app.post('/api/calendar/events', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = calendarEventCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const event = await withTenant(tenantIdOf(req), async (c) => {
        const created = await createLeadEvent(c, tenantIdOf(req), parsed.data, user.id, req.ip);
        await processDueAppointmentAlerts(c, tenantIdOf(req));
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
      const event = await withTenant(tenantIdOf(req), async (c) => {
        const updated = await updateLeadEvent(c, tenantIdOf(req), id, parsed.data, user.id, req.ip);
        await processDueAppointmentAlerts(c, tenantIdOf(req));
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
      return await withTenant(tenantIdOf(req), (c) => deleteLeadEvent(c, tenantIdOf(req), id, user.id, req.ip));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- white-label settings ----------
  app.get('/api/settings/branding', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const branding = await withTenant(tenantIdOf(req), (c) => getBranding(c, tenantIdOf(req)));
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
    const branding = await withTenant(tenantIdOf(req), (c) =>
      updateBranding(c, tenantIdOf(req), parsed.data, user.id, req.ip),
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
      const result = await withTenant(tenantIdOf(req), (c) =>
        createLead(c, tenantIdOf(req), leadData, {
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
    const sourceRows = await withTenant(tenantIdOf(req), (c) =>
      c.query('select source_key from lead_sources where tenant_id = $1', [tenantIdOf(req)]),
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
      const batchResults = await withTenant(tenantIdOf(req), (c) =>
        runLeadImportBatch(c, tenantIdOf(req), batch, { userId: user.id, ip: req.ip }),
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
    const detail = await withTenant(tenantIdOf(req), (c) => getLeadDetail(c, id, tenantIdOf(req)));
    if (!detail) return reply.code(404).send({ error: 'not_found' });
    const lead = (detail as { lead?: { product_interest?: string | null } }).lead;
    const certificate_gate = lead
      ? await withTenant(tenantIdOf(req), (c) =>
          coachGateForLead(c, tenantIdOf(req), user.id, user.role, lead.product_interest ?? null),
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
      return await withTenant(tenantIdOf(req), async (c) => {
        if (parsed.data.status) {
          await assertCertificateGate(c, tenantIdOf(req), { id: user.id, role: user.role }, id, parsed.data.status);
        }
        return updateLead(c, tenantIdOf(req), id, parsed.data, user.id, req.ip);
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
      const referral = await withTenant(tenantIdOf(req), (c) =>
        createReferral(
          c, tenantIdOf(req), id, parsed.data, user.id, req.ip,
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
    const carriers = await withTenant(tenantIdOf(req), (c) => listCarriers(c, tenantIdOf(req)));
    return { carriers };
  });

  app.post('/api/carriers', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = carrierSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const carrier = await withTenant(tenantIdOf(req), (c) =>
        createCarrier(c, tenantIdOf(req), parsed.data, user.id, req.ip),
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
      const carrier = await withTenant(tenantIdOf(req), (c) =>
        updateCarrier(c, tenantIdOf(req), id, parsed.data, user.id, req.ip),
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
      return await withTenant(tenantIdOf(req), (c) => deleteCarrier(c, tenantIdOf(req), id, user.id, req.ip));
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
      const result = await withTenant(tenantIdOf(req), (c) => matchForTenant(c, tenantIdOf(req), parsed.data));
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
      const saved = await withTenant(tenantIdOf(req), async (c) => {
        const result = await matchForTenant(c, tenantIdOf(req), parsed.data);
        return saveQualification(c, tenantIdOf(req), id, parsed.data, result, user.id, req.ip);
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
      const result = await withTenant(tenantIdOf(req), (c) =>
        setChosenCarrier(c, tenantIdOf(req), id, parsed.data.carrier_id, user.id, req.ip),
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
    const businesses = await withTenant(tenantIdOf(req), (c) => listBusinesses(c, tenantIdOf(req)));
    return { businesses };
  });

  app.post('/api/businesses', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = businessSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const business = await withTenant(tenantIdOf(req), (c) => createBusiness(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => getBusinessDetail(c, tenantIdOf(req), id));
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
      const business = await withTenant(tenantIdOf(req), (c) => updateBusiness(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      return await withTenant(tenantIdOf(req), (c) => deleteBusiness(c, tenantIdOf(req), id, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => addBusinessPerson(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => updateBusinessPerson(c, tenantIdOf(req), id, personRowId, parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => deleteBusinessPerson(c, tenantIdOf(req), id, personRowId, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => addBusinessAdvisor(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => updateBusinessAdvisor(c, tenantIdOf(req), id, advisorId, parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => deleteBusinessAdvisor(c, tenantIdOf(req), id, advisorId, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => addBusinessCoverage(c, tenantIdOf(req), id, parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => updateBusinessCoverage(c, tenantIdOf(req), id, coverageId, parsed.data, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), (c) => deleteBusinessCoverage(c, tenantIdOf(req), id, coverageId, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await saveAssessment(c, tenantIdOf(req), id, parsed.data, { userId: user.id, ip: req.ip, source: 'crm' });
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await saveBusinessMatch(c, tenantIdOf(req), id, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await deleteBusinessMatch(c, tenantIdOf(req), id, matchId, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await chooseBusinessMatchCarrier(c, tenantIdOf(req), id, matchId, parsed.data.carrier_id, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await addBusinessMatchRequirement(c, tenantIdOf(req), id, matchId, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await updateBusinessMatchRequirement(c, tenantIdOf(req), id, matchId, requirementId, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const caseFile = await withTenant(tenantIdOf(req), (c) => getBusinessCaseFile(c, tenantIdOf(req), id));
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await addBusinessDocument(c, tenantIdOf(req), id, parsed.data, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const document = await withTenant(tenantIdOf(req), (c) => getBusinessDocumentData(c, tenantIdOf(req), id, docId, user.id, req.ip));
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
      const business = await withTenant(tenantIdOf(req), async (c) => {
        await deleteBusinessDocument(c, tenantIdOf(req), id, docId, user.id, req.ip);
        return getBusinessDetail(c, tenantIdOf(req), id);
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
      const brief = await withTenant(tenantIdOf(req), (c) => latestBusinessBrief(c, tenantIdOf(req), id));
      return { brief };
    } catch (e) {
      return businessFail(reply, e);
    }
  });

  // ---------- Phase 11 / 13: shared call scripts (team library) ----------
  app.get('/api/scripts', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const scripts = await withTenant(tenantIdOf(req), (c) => listScripts(c, tenantIdOf(req)));
    return { scripts };
  });

  app.post('/api/scripts', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = scriptCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const script = await withTenant(tenantIdOf(req), (c) =>
        createScript(c, tenantIdOf(req), parsed.data, user.id, req.ip),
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
      const script = await withTenant(tenantIdOf(req), (c) =>
        renameScript(c, tenantIdOf(req), id, parsed.data, user.id, req.ip),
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
      return await withTenant(tenantIdOf(req), (c) =>
        deleteScript(c, tenantIdOf(req), id, user.id, req.ip),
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
      const scripts = await withTenant(tenantIdOf(req), (c) =>
        setLeadScripts(c, tenantIdOf(req), id, parsed.data.script_ids, user.id, req.ip),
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
    return await withTenant(tenantIdOf(req), (c) => getDialSettings(c, tenantIdOf(req), user.id));
  });

  app.put('/api/dial/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = dialPhoneSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) =>
        setDialPhone(c, tenantIdOf(req), user.id, parsed.data.phone, req.ip),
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
      const call = await withTenant(tenantIdOf(req), (c) =>
        startBridgeCall(c, tenantIdOf(req), user.id, parsed.data.lead_id, req.ip),
      );
      return call;
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
      throw e;
    }
  });

  // Public bridge XML endpoint that Telnyx or Twilio fetches when the user answers
  // their iPhone. No login: protected by the short-lived signed token in the URL.
  // Twilio sends AnsweredBy on this request; Telnyx sends it to the same URL as a
  // GET StatusCallback. A POST form/JSON body is accepted too.
  app.get('/api/voice/bridge/twiml', async (req, reply) => {
    const q = req.query as Record<string, string | undefined>;
    const answeredBy = q.AnsweredBy ?? q.answeredBy ?? null;
    const { status, xml } = bridgeTwiml(q.token, answeredBy);
    return reply.code(status).type('text/xml; charset=utf-8').send(xml);
  });

  // Callback fields can arrive as a JSON object, a form-urlencoded string, a
  // parsed form object, a URLSearchParams or a raw Buffer. Normalize all shapes
  // so Twilio POST form callbacks and Telnyx callbacks both work.
  const bridgeCallbackFields = (raw: unknown): Record<string, string | undefined> => {
    if (typeof raw === 'string') return Object.fromEntries(new URLSearchParams(raw));
    if (raw instanceof URLSearchParams) return Object.fromEntries(raw);
    if (Buffer.isBuffer(raw)) return Object.fromEntries(new URLSearchParams(raw.toString('utf8')));
    if (raw && typeof raw === 'object') {
      const out: Record<string, string | undefined> = {};
      for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
        if (typeof value === 'string') out[key] = value;
        else if (Array.isArray(value) && typeof value[0] === 'string') out[key] = value[0];
      }
      return out;
    }
    return {};
  };
  const bridgeCallbackField = (fields: Record<string, string | undefined>, name: string): string | undefined => {
    const want = name.toLowerCase();
    for (const [key, value] of Object.entries(fields)) {
      if (key.toLowerCase() === want && value !== undefined) return value;
    }
    return undefined;
  };

  app.post('/api/voice/bridge/twiml', async (req, reply) => {
    const q = bridgeCallbackFields(req.query);
    const body = bridgeCallbackFields(req.body);
    const token = bridgeCallbackField(q, 'token') ?? bridgeCallbackField(body, 'token');
    const answeredBy = bridgeCallbackField(body, 'AnsweredBy') ?? bridgeCallbackField(q, 'AnsweredBy') ?? null;
    const { status, xml } = bridgeTwiml(token, answeredBy);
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
    const result = await withTenant(tenantIdOf(req), (c) => softDeleteLeads(c, tenantIdOf(req), [id], user.id, req.ip));
    if (result.deleted.length === 0) return reply.code(404).send({ error: 'not_found' });
    return { deleted: result.deleted, not_found: result.not_found };
  });

  app.post('/api/leads/bulk-delete', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = leadIdsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(tenantIdOf(req), (c) =>
      softDeleteLeads(c, tenantIdOf(req), parsed.data.lead_ids, user.id, req.ip),
    );
    return result;
  });

  // Change the call language for selected leads (English ↔ Spanish).
  app.post('/api/leads/bulk-language', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = leadLanguageBulkSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(tenantIdOf(req), (c) =>
      bulkUpdateLeadLanguage(c, tenantIdOf(req), parsed.data.lead_ids, parsed.data.language, user.id, req.ip),
    );
    return result;
  });

  // Dismiss selected leads: mark them not interested (moves them to the Not interested tab).
  app.post('/api/leads/bulk-dismiss', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = leadIdsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(tenantIdOf(req), (c) =>
      bulkDismissLeads(c, tenantIdOf(req), parsed.data.lead_ids, user.id, req.ip),
    );
    return result;
  });

  // ---------- Phase 25: JDI ringless voicemail and text queue ----------
  app.get('/api/jdi/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    await withTenant(tenantIdOf(req), async (c) => {
      try {
        await syncJdiMissedTriggers(c, tenantIdOf(req));
        await processDueJdiSends(c, tenantIdOf(req));
      } catch {
        // Status must load even if the timer work fails.
      }
    });
    return withTenant(tenantIdOf(req), (c) => getJdiStatus(c, tenantIdOf(req)));
  });

  app.patch('/api/jdi/settings', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = jdiSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', details: parsed.error.flatten() });
    return withTenant(tenantIdOf(req), (c) => updateJdiSettings(c, tenantIdOf(req), parsed.data, req.ip));
  });

  app.post('/api/jdi/audio/upload', { bodyLimit: 14 * 1024 * 1024 }, async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = jdiAudioUploadSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(tenantIdOf(req), (c) => uploadJdiAudio(c, tenantIdOf(req), parsed.data));
  });

  app.post('/api/jdi/audio/tts', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = jdiTtsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(tenantIdOf(req), (c) => generateJdiTts(c, tenantIdOf(req), parsed.data));
  });

  app.post('/api/jdi/send', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = jdiSendSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const result = await withTenant(tenantIdOf(req), async (c) => {
      const out = await createJdiSends(c, tenantIdOf(req), parsed.data.lead_ids, {
        trigger: 'manual', scheduled_at: parsed.data.scheduled_at ?? null, channel: parsed.data.channel,
      }, user.id, req.ip);
      try {
        await processDueJdiSends(c, tenantIdOf(req));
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
    return withTenant(tenantIdOf(req), (c) => actOnJdiSend(c, tenantIdOf(req), String((req.params as { id: string }).id), parsed.data.action));
  });

  // ---------- Phase 8: texts (SMS) and voice drops ----------
  app.get('/api/messages/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getMessageStatus(c, tenantIdOf(req)));
  });

  app.post('/api/messages/campaigns', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = messageCampaignSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: parsed.error.issues[0]?.message ?? 'validation_error' });
    try {
      const result = await withTenant(tenantIdOf(req), (c) =>
        createMessageCampaign(c, tenantIdOf(req), parsed.data, user.id, req.ip),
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
    return withTenant(tenantIdOf(req), (c) => claimMessageJob(c, tenantIdOf(req), parsed.data.worker_id || 'worker'));
  });

  app.post('/api/messages/worker/jobs/:id/complete', async (req, reply) => {
    if (!messageGate(req, reply)) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = messageWorkerCompleteSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => completeMessageJob(c, tenantIdOf(req), id, parsed.data));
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
      const activity = await withTenant(tenantIdOf(req), (c) =>
        addNote(c, tenantIdOf(req), id, parsed.data.body, user.id, req.ip),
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
    return withTenant(tenantIdOf(req), (c) => getDashboard(c, tenantIdOf(req)));
  });

  // ---------- Web push notifications (phone alerts for new leads and new messages) ----------
  // ---------- Prospecting automations (off until the owner turns each one on) ----------
  app.get('/api/automations', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), async (c) => ({ automations: await listAutomations(c, tenantIdOf(req)) }));
  });

  app.get('/api/automations/runs', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const q = req.query as { key?: string };
    return withTenant(tenantIdOf(req), async (c) => ({ runs: await listRuns(c, tenantIdOf(req), q.key ?? null) }));
  });

  app.get('/api/automations/followups', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), async (c) => ({ due: await listFollowupDue(c, tenantIdOf(req)) }));
  });

  app.post('/api/automations/reactivation/preview', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = reactivationPreviewSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(tenantIdOf(req), (c) => previewReactivation(c, tenantIdOf(req), parsed.data));
  });

  app.post('/api/automations/reactivation/send', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = reactivationSendSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(tenantIdOf(req), async (c) => sendReactivation(c, tenantIdOf(req), parsed.data, user.id));
  });

  app.get('/api/automations/digest/preview', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const q = req.query as { locale?: string };
    return withTenant(tenantIdOf(req), async (c) => {
      const res = await sendWeeklyDigest(c, tenantIdOf(req), user.id, { previewLocale: q.locale === 'es' ? 'es' : 'en' });
      return { text: res.text };
    });
  });

  app.post('/api/automations/digest/send', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), async (c) => {
      const res = await sendWeeklyDigest(c, tenantIdOf(req), user.id);
      return { sent: res.sent, reason: res.reason ?? null, text: res.text };
    });
  });

  app.post('/api/automations/:key/run', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    return withTenant(tenantIdOf(req), async (c) => ({ result: await runAutomationNow(c, tenantIdOf(req), key, user.id) }));
  });

  app.patch('/api/automations/:key', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { key } = req.params as { key: string };
    const parsed = automationUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    return withTenant(tenantIdOf(req), async (c) => ({
      automation: await updateAutomation(c, tenantIdOf(req), key, parsed.data, user.id, req.ip ?? null),
    }));
  });

  // Lead tasks (created by automations; the agent marks them done or dismissed).
  app.get('/api/leads/:id/tasks', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    return withTenant(tenantIdOf(req), async (c) => ({ tasks: await listLeadTasks(c, tenantIdOf(req), id) }));
  });

  app.patch('/api/leads/:id/tasks/:taskId', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const { taskId } = req.params as { id: string; taskId: string };
    const status = (req.body as { status?: string } | null)?.status;
    if (!UUID_RE.test(taskId) || (status !== 'open' && status !== 'done' && status !== 'dismissed')) {
      return reply.code(422).send({ error: 'validation_error' });
    }
    return withTenant(tenantIdOf(req), async (c) => ({ task: await updateLeadTaskStatus(c, tenantIdOf(req), taskId, status) }));
  });

  app.get('/api/push/settings', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getPushSettings(c, tenantIdOf(req), user.id));
  });

  app.post('/api/push/subscribe', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = pushSubscribeSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      const settings = await withTenant(tenantIdOf(req), (c) =>
        savePushSubscription(c, tenantIdOf(req), user.id, parsed.data, typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null),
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
    return withTenant(tenantIdOf(req), (c) => removePushSubscription(c, tenantIdOf(req), user.id, parsed.data.endpoint));
  });

  app.patch('/api/push/preferences', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    const parsed = pushPreferencesSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    try {
      return await withTenant(tenantIdOf(req), (c) => updatePushPreferences(c, tenantIdOf(req), user.id, parsed.data));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  app.post('/api/push/test', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await withTenant(tenantIdOf(req), (c) => sendTestPush(c, tenantIdOf(req), user.id));
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code });
      throw e;
    }
  });

  // ---------- Billing plans and subscription state ----------
  app.get('/api/billing/plans', async () => ({ plans: PLAN_LIST }));

  app.get('/api/billing/status', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(user.tenant_id, async (c) => ({
      billing: await getBilling(c, user.tenant_id),
      plans: PLAN_LIST,
    }));
  });

  app.patch('/api/billing/plan', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const plan = (req.body as { plan?: unknown } | null)?.plan;
    if (!isPlanKey(plan)) return reply.code(422).send({ error: 'invalid_plan', message: 'Choose a paid plan.' });
    try {
      const billing = await withTenant(user.tenant_id, (c) => setTenantPlan(c, user.tenant_id, plan));
      return { billing, plans: PLAN_LIST };
    } catch (e) {
      if (e instanceof DomainError) return reply.code(e.status).send({ error: e.code, message: e.message });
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

  // Public review page and API. Review tokens are unique across all agencies.
  app.get('/r/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const tenantId = await findTenantByReviewToken(pool, token);
    if (!tenantId) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>Review link not found.</p>');
    const data = await withTenant(tenantId, (c) => getPublicReview(c, tenantId, token));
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
      const tenantId = await findTenantByReviewToken(pool, token);
      if (!tenantId) return reply.code(404).send({ error: 'not_found', message: 'Review link not found.' });
      return await withTenant(tenantId, (c) => submitReview(c, tenantId, token, parsed.data));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public landing pages. Public page slugs are unique across all agencies.
  app.get('/s/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const tenantId = await findTenantByLandingSlug(pool, slug);
    if (!tenantId) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>This page is not published.</p>');
    const data = await withTenant(tenantId, (c) => getPublicLandingPage(c, tenantId, slug));
    if (!data) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>This page is not published.</p>');
    return reply.header('Cache-Control', 'no-store').type('text/html').send(renderLandingHtml(data.page, data.brand));
  });

  app.post('/api/v1/sites/:slug/submit', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = landingSubmitSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const tenantId = await findTenantByLandingSlug(pool, slug);
      if (!tenantId) return reply.code(404).send({ error: 'not_found', message: 'Landing page not found.' });
      const gate = await withTenant(tenantId, (c) => checkGrowthAccess(c, tenantId, 'sites'));
      if (!gate.ok) return reply.code(gate.status ?? 402).send({ error: gate.error, message: gate.message });
      const result = await withTenant(tenantId, (c) =>
        submitLandingPage(c, tenantId, slug, parsed.data, {
          ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        }),
      );
      kickPushOutbox();
      return reply.code(201).send(result);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public forms and surveys. Public form slugs are unique across all agencies.
  app.get('/f/:slug', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    const tenantId = await findTenantByFormSlug(pool, slug);
    if (!tenantId) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>This form is not published.</p>');
    const data = await withTenant(tenantId, (c) => getPublicGrowthForm(c, tenantId, slug));
    if (!data) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>This form is not published.</p>');
    return reply.header('Cache-Control', 'no-store').type('text/html').send(renderGrowthFormHtml(data.form, data.brand));
  });

  app.post('/api/v1/forms/:slug/submit', async (req, reply) => {
    const { slug } = req.params as { slug: string };
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = formSubmitSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const tenantId = await findTenantByFormSlug(pool, slug);
      if (!tenantId) return reply.code(404).send({ error: 'not_found', message: 'Form not found.' });
      const gate = await withTenant(tenantId, (c) => checkGrowthAccess(c, tenantId, 'sites'));
      if (!gate.ok) return reply.code(gate.status ?? 402).send({ error: gate.error, message: gate.message });
      const result = await withTenant(tenantId, async (c) => {
        const out = await submitGrowthForm(c, tenantId, slug, parsed.data, {
          ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        });
        if (out.lead_id) {
          await enrollLeadInTriggerWorkflows(c, tenantId, 'form_submitted', out.lead_id);
          await enrollLeadInTriggerWorkflows(c, tenantId, 'new_lead', out.lead_id);
        }
        return out;
      });
      kickPushOutbox();
      return reply.code(201).send(result);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public payment page. Payment tokens are unique across all agencies.
  app.get('/pay/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const tenantId = await findTenantByPaymentToken(pool, token);
    if (!tenantId) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>Payment link not found.</p>');
    const data = await withTenant(tenantId, (c) => getPublicPayment(c, tenantId, token));
    if (!data) return reply.code(404).type('text/html').send('<!doctype html><meta charset="utf-8"><p>Payment link not found.</p>');
    return reply.header('Cache-Control', 'no-store').type('text/html').send(renderPaymentHtml(data, growthBaseUrl(req)));
  });

  app.get('/api/v1/payments/:token', async (req, reply) => {
    const { token } = req.params as { token: string };
    const tenantId = await findTenantByPaymentToken(pool, token);
    if (!tenantId) return reply.code(404).send({ error: 'not_found' });
    const data = await withTenant(tenantId, (c) => getPublicPayment(c, tenantId, token));
    if (!data) return reply.code(404).send({ error: 'not_found' });
    return { status: data.payment.status, description: data.payment.description, amount_cents: data.payment.amount_cents, currency: data.payment.currency, brand_name: data.brand.brand_name };
  });

  app.post('/api/v1/payments/:token/sync', async (req, reply) => {
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const { token } = req.params as { token: string };
    try {
      const tenantId = await findTenantByPaymentToken(pool, token);
      if (!tenantId) return reply.code(404).send({ error: 'not_found', message: 'Payment link not found.' });
      const existing = await withTenant(tenantId, (c) => getPaymentRequestByToken(c, tenantId, token));
      if (!existing) return reply.code(404).send({ error: 'not_found', message: 'Payment link not found.' });
      if (existing.status !== 'paid' && existing.stripe_session_id) {
        // Network call runs outside the database transaction.
        const paid = await fetchStripeSessionPaid(tenantId, existing.stripe_session_id);
        if (paid) {
          const updated = await withTenant(tenantId, (c) => applyStripePaid(c, tenantId, existing.id));
          return { status: updated.status };
        }
      }
      return { status: existing.status };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Public AI receptionist chat and missed-call text-back hook.
  // Each agency has its own allowed website origins. The origin picks the agency.
  const receptionistTenantAndCors = async (req: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    const origin = String(req.headers.origin ?? '').trim().replace(/\/+$/, '');
    const tenantId = await resolveReceptionistTenant(pool, origin);
    if (tenantId && origin) {
      reply.header('Access-Control-Allow-Origin', origin);
      reply.header('Vary', 'Origin');
      reply.header('Access-Control-Allow-Methods', 'POST, OPTIONS');
      reply.header('Access-Control-Allow-Headers', 'content-type');
      reply.header('Access-Control-Max-Age', '600');
    }
    return tenantId;
  };

  app.options('/api/v1/receptionist/chat', async (req, reply) => {
    await receptionistTenantAndCors(req, reply);
    return reply.code(204).send();
  });

  // Embeddable receptionist chat widget. The agency pastes one script tag on its website.
  // The browser sends the website Origin, so the server picks the agency from its allowlist.
  app.get('/api/v1/receptionist/widget.js', async (_req, reply) => {
    const js = `(function(){
  if(window.__aqtivelyReceptionistWidget)return;
  window.__aqtivelyReceptionistWidget=true;
  var s=document.currentScript;
  var base=s&&s.src?new URL(s.src).origin:location.origin;
  var history=[];var busy=false;
  var btn=document.createElement('button');
  btn.type='button';btn.setAttribute('aria-label','Open chat');btn.textContent='Chat';
  btn.style.cssText='position:fixed;right:20px;bottom:20px;z-index:2147483000;border:0;border-radius:999px;padding:12px 18px;background:#1f4fd1;color:#fff;font:700 14px system-ui,sans-serif;cursor:pointer;box-shadow:0 10px 30px rgba(15,30,61,.3)';
  var box=document.createElement('div');
  box.style.cssText='position:fixed;right:20px;bottom:76px;z-index:2147483000;width:min(360px,calc(100vw - 32px));height:min(480px,calc(100vh - 110px));background:#fff;border:1px solid #d9e1ee;border-radius:16px;box-shadow:0 25px 60px rgba(15,30,61,.28);display:none;flex-direction:column;overflow:hidden;font:14px system-ui,sans-serif;color:#13203a';
  var head=document.createElement('div');head.textContent='Chat with us';head.style.cssText='padding:12px 14px;background:#1f4fd1;color:#fff;font-weight:700';
  var log=document.createElement('div');log.style.cssText='flex:1;overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:8px;background:#f7f9fc';
  var form=document.createElement('form');form.style.cssText='display:flex;gap:6px;padding:10px;border-top:1px solid #e4e9f2';
  var input=document.createElement('input');input.type='text';input.maxLength=2000;input.placeholder='Type your question';input.setAttribute('aria-label','Your question');input.style.cssText='flex:1;min-width:0;padding:9px 10px;border:1px solid #d4dbe8;border-radius:9px;font:14px system-ui,sans-serif';
  var send=document.createElement('button');send.type='submit';send.textContent='Send';send.style.cssText='border:0;border-radius:9px;padding:9px 12px;background:#1f4fd1;color:#fff;font-weight:700;cursor:pointer';
  form.appendChild(input);form.appendChild(send);box.appendChild(head);box.appendChild(log);box.appendChild(form);
  document.body.appendChild(btn);document.body.appendChild(box);
  function bubble(text,who){var d=document.createElement('div');d.textContent=text;d.style.cssText='max-width:85%;padding:9px 11px;border-radius:12px;line-height:1.4;white-space:pre-wrap;'+(who==='user'?'align-self:flex-end;background:#1f4fd1;color:#fff':'align-self:flex-start;background:#fff;border:1px solid #dbe3ef;color:#13203a');log.appendChild(d);log.scrollTop=log.scrollHeight;}
  btn.addEventListener('click',function(){box.style.display=box.style.display==='flex'?'none':'flex';if(box.style.display==='flex'){if(!log.childNodes.length)bubble('Hi! How can we help you today?','bot');input.focus();}});
  form.addEventListener('submit',function(e){e.preventDefault();var q=input.value.trim();if(!q||busy)return;busy=true;send.disabled=true;input.value='';bubble(q,'user');history.push({role:'user',content:q});
    fetch(base+'/api/v1/receptionist/chat',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({question:q,history:history.slice(-8)})})
      .then(function(r){return r.json().then(function(j){return {ok:r.ok,j:j}})}) 
      .then(function(res){var a=res.ok&&res.j.answer?res.j.answer:(res.j&&res.j.message)||'Sorry, chat is not available right now.';bubble(a,'bot');history.push({role:'assistant',content:a});})
      .catch(function(){bubble('Connection error. Please try again.','bot');})
      .finally(function(){busy=false;send.disabled=false;input.focus();});
  });
})();`;
    return reply.header('Cache-Control', 'no-store').type('application/javascript; charset=utf-8').send(js);
  });

  app.post('/api/v1/receptionist/chat', async (req, reply) => {
    const tenantId = await receptionistTenantAndCors(req, reply);
    if (!tenantId) return reply.code(403).send({ error: 'origin_not_allowed', message: 'This website is not allowed to call the receptionist.' });
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = receptionistChatSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const gate = await withTenant(tenantId, (c) => checkGrowthAccess(c, tenantId, 'receptionist'));
    if (!gate.ok) return reply.code(gate.status ?? 402).send({ error: gate.error, message: gate.message });
    try {
      return await receptionistAnswerFlow(tenantId, parsed.data);
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.options('/api/v1/receptionist/missed-call', async (req, reply) => {
    await receptionistTenantAndCors(req, reply);
    return reply.code(204).send();
  });

  app.post('/api/v1/receptionist/missed-call', async (req, reply) => {
    const tenantId = await receptionistTenantAndCors(req, reply);
    if (!tenantId) return reply.code(403).send({ error: 'origin_not_allowed', message: 'This website is not allowed to call the receptionist.' });
    if (!chatAllowed(req.ip ?? 'unknown')) return reply.code(429).send({ error: 'too_many_requests' });
    const parsed = missedCallSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error' });
    const gate = await withTenant(tenantId, (c) => checkGrowthAccess(c, tenantId, 'receptionist'));
    if (!gate.ok) return reply.code(gate.status ?? 402).send({ error: gate.error, message: gate.message });
    try {
      return await withTenant(tenantId, (c) => recordMissedCall(c, tenantId, parsed.data));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Social publishing worker (x-social-token). Each agency has its own worker token.
  const socialGate = async (req: FastifyRequest, reply: FastifyReply): Promise<string | null> => {
    const resolved = await resolveSocialWorkerTenant(req.headers['x-social-token']);
    if (!resolved.configured) {
      reply.code(503).send({ error: 'social_not_configured' });
      return null;
    }
    if (!resolved.tenantId) {
      reply.code(401).send({ error: 'social_worker_unauthorized' });
      return null;
    }
    const tenantId = resolved.tenantId;
    const gate = await withTenant(tenantId, (c) => checkGrowthAccess(c, tenantId, 'social'));
    if (!gate.ok) {
      reply.code(gate.status ?? 402).send({ error: gate.error, message: gate.message });
      return null;
    }
    return tenantId;
  };

  app.post('/api/social/worker/claim', async (req, reply) => {
    const tenantId = await socialGate(req, reply);
    if (!tenantId) return;
    const workerId = String((req.body as { worker_id?: string } | null)?.worker_id ?? 'worker').slice(0, 80);
    return withTenant(tenantId, (c) => claimSocialPost(c, tenantId, workerId));
  });

  app.post('/api/social/worker/posts/:id/complete', async (req, reply) => {
    const tenantId = await socialGate(req, reply);
    if (!tenantId) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const body = (req.body ?? {}) as { ok?: boolean; external_id?: string; error?: string };
    try {
      return await withTenant(tenantId, (c) =>
        completeSocialPost(c, tenantId, id, { ok: body.ok !== false, external_id: body.external_id ?? null, error: body.error ?? null }),
      );
    } catch (e) {
      return growthError(reply, e);
    }
  });

  // Authenticated Growth suite routes.
  app.get('/api/growth/overview', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    return withTenant(tenantIdOf(req), (c) => getGrowthOverview(c, tenantIdOf(req)));
  });

  app.patch('/api/growth/settings', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = growthSettingsSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const settings = await withTenant(tenantIdOf(req), (c) => updateGrowthSettings(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const review = await withTenant(tenantIdOf(req), (c) => createReviewRequest(c, tenantIdOf(req), parsed.data, user.id, req.ip));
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
      const result = await withTenant(tenantIdOf(req), (c) => sendReviewRequest(c, tenantIdOf(req), id, growthBaseUrl(req), user.id, req.ip));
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
      return await suggestReviewReplyFlow(tenantIdOf(req), id, model);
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
      const review = await withTenant(tenantIdOf(req), (c) => updateReviewRequest(c, tenantIdOf(req), id, parsed.data));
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
      return await withTenant(tenantIdOf(req), (c) => deleteReviewRequest(c, tenantIdOf(req), id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.get('/api/growth/social/connection', async (req, reply) => {
    const user = await requireUser(req, reply);
    if (!user) return;
    try {
      return await getSocialConnectionFlow(tenantIdOf(req));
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
      const created = await withTenant(tenantIdOf(req), (c) => createSocialPost(c, tenantIdOf(req), parsed.data, user.id, req.ip, growthBaseUrl(req)));
      let post = created;
      if (parsed.data.publish_now) {
        try {
          post = await publishSocialPostFlow(tenantIdOf(req), created.id);
        } catch (e) {
          await withTenant(tenantIdOf(req), (c) => deleteSocialPost(c, tenantIdOf(req), created.id)).catch(() => {});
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
      return await draftSocialPosts(tenantIdOf(req), parsed.data);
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
      let post = await withTenant(tenantIdOf(req), (c) => updateSocialPost(c, tenantIdOf(req), id, parsed.data, growthBaseUrl(req)));
      if (post.status === 'queued') {
        post = await publishSocialPostFlow(tenantIdOf(req), id);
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
      const post = await publishSocialPostFlow(tenantIdOf(req), id);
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
      return await withTenant(tenantIdOf(req), (c) => deleteSocialPost(c, tenantIdOf(req), id));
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
      const page = await withTenant(tenantIdOf(req), (c) => createLandingPage(c, tenantIdOf(req), parsed.data, user.id));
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
      const page = await withTenant(tenantIdOf(req), (c) => updateLandingPage(c, tenantIdOf(req), id, parsed.data));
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
      return await withTenant(tenantIdOf(req), (c) => deleteLandingPage(c, tenantIdOf(req), id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/forms', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = growthFormSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const form = await withTenant(tenantIdOf(req), (c) => createGrowthForm(c, tenantIdOf(req), parsed.data, user.id));
      return reply.code(201).send({ form });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/forms/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = growthFormUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const form = await withTenant(tenantIdOf(req), (c) => updateGrowthForm(c, tenantIdOf(req), id, parsed.data));
      return { form };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/forms/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(tenantIdOf(req), (c) => deleteGrowthForm(c, tenantIdOf(req), id));
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.post('/api/growth/products', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const parsed = growthProductSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const product = await withTenant(tenantIdOf(req), (c) => createProduct(c, tenantIdOf(req), parsed.data, user.id));
      return reply.code(201).send({ product });
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.patch('/api/growth/products/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    const parsed = growthProductUpdateSchema.safeParse(req.body ?? {});
    if (!parsed.success) return reply.code(422).send({ error: 'validation_error', message: validationMessage(parsed.error.issues) });
    try {
      const product = await withTenant(tenantIdOf(req), (c) => updateProduct(c, tenantIdOf(req), id, parsed.data));
      return { product };
    } catch (e) {
      return growthError(reply, e);
    }
  });

  app.delete('/api/growth/products/:id', async (req, reply) => {
    const user = await requireAdmin(req, reply);
    if (!user) return;
    const { id } = req.params as { id: string };
    if (!UUID_RE.test(id)) return reply.code(404).send({ error: 'not_found' });
    try {
      return await withTenant(tenantIdOf(req), (c) => deleteProduct(c, tenantIdOf(req), id));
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
      const payment = await withTenant(tenantIdOf(req), (c) => createPaymentRequest(c, tenantIdOf(req), parsed.data, user.id, req.ip, growthBaseUrl(req)));
      if (parsed.data.create_checkout) {
        try {
          // Network call runs outside the database transaction.
          const session = await createStripeCheckoutSession(payment, tenantIdOf(req), growthBaseUrl(req));
          const saved = await withTenant(tenantIdOf(req), (c) => saveStripeCheckout(c, tenantIdOf(req), payment.id, session.id, session.url));
          return reply.code(201).send({ payment: saved });
        } catch (e) {
          // Do not leave a payment row without the checkout the owner asked for.
          await withTenant(tenantIdOf(req), (c) => deletePaymentRequest(c, tenantIdOf(req), payment.id)).catch(() => {});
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
      const existing = await withTenant(tenantIdOf(req), (c) => getPaymentRequest(c, tenantIdOf(req), id));
      if (!existing) return reply.code(404).send({ error: 'not_found', message: 'Payment request not found.' });
      if (existing.status !== 'paid' && existing.stripe_session_id) {
        // Network call runs outside the database transaction.
        const paid = await fetchStripeSessionPaid(tenantIdOf(req), existing.stripe_session_id);
        if (paid) {
          const payment = await withTenant(tenantIdOf(req), (c) => applyStripePaid(c, tenantIdOf(req), id));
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
      const payment = await withTenant(tenantIdOf(req), (c) => markPaymentPaid(c, tenantIdOf(req), id, user.id, req.ip));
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
      const payment = await withTenant(tenantIdOf(req), (c) => cancelPayment(c, tenantIdOf(req), id));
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
      const schedule = await withTenant(tenantIdOf(req), (c) => createReportSchedule(c, tenantIdOf(req), parsed.data, user.id));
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
      const schedule = await withTenant(tenantIdOf(req), (c) => updateReportSchedule(c, tenantIdOf(req), id, parsed.data));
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
      return await withTenant(tenantIdOf(req), (c) => deleteReportSchedule(c, tenantIdOf(req), id));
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
      return await withTenant(tenantIdOf(req), (c) => sendReportSchedule(c, tenantIdOf(req), id));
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
      return await draftWorkflow(tenantIdOf(req), parsed.data);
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
      const workflow = await withTenant(tenantIdOf(req), (c) => createWorkflow(c, tenantIdOf(req), parsed.data, user.id));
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
      const workflow = await withTenant(tenantIdOf(req), (c) => updateWorkflow(c, tenantIdOf(req), id, parsed.data));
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
      return await withTenant(tenantIdOf(req), (c) => deleteWorkflow(c, tenantIdOf(req), id));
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
      return await withTenant(tenantIdOf(req), (c) => runWorkflowNow(c, tenantIdOf(req), id, user.id));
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
      return await withTenant(tenantIdOf(req), (c) => updateInquiry(c, tenantIdOf(req), id, status));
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
      // Run Growth jobs for every agency with an active subscription or trial.
      void (async () => {
        try {
          const activeTenants = await listActiveGrowthTenants(pool);
          for (const tid of activeTenants.slice(0, 200)) {
            await withTenant(tid, async (c) => {
              await runScheduledAutomations(c, tid);
              try {
                await runDueReportSchedules(c, tid);
                await runEnabledWorkflows(c, tid);
                await runDueWorkflowEnrollments(c, tid);
                await processDueReviewRequests(c, tid, scheduledBaseUrl);
              } catch {
                // Growth suite jobs are best effort; prospecting automations must still run.
              }
            }).catch(() => {});
            // Social publish uses its own transactions so the webhook call never holds a database write lock.
            await processDueSocialPosts(tid).catch(() => {});
          }
        } catch {
          // A timer failure must not stop the server.
        }
      })();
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
