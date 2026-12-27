/**
 * Public Unauthenticated Router for OHPEA Website
 * Mounted at /api/public without authentication requirements.
 */

import { Router, Request, Response, NextFunction } from 'express';
import multer from 'multer';
import path from 'path';
import fs from 'fs';
import rateLimit from 'express-rate-limit';
import { query } from '../backend/database.js';
import { PRIVATE_UPLOAD_PATH } from '../config/multer.js';
import { success, paginated, fail } from '../utils/response.js';
import {
  buildPublicProgram,
  buildPublicAnnouncement,
  buildPublicPartner,
  buildPublicActivity,
} from '../services/public/publicMappers.js';
import {
  DuplicateRegistrationError,
  RegistrationValidationError,
  validateRegistrationInput,
  processRegistrationFilesAndSave,
  isPhoneOtpRequired,
  type UploadedDoc,
} from '../services/public/registrationService.js';
import { normalizeEthiopianPhone } from '../utils/phone.js';
import { translations } from '../translations.js';
import { sendRegistrationSms } from '../services/smsNotificationService.js';
import { readSetting } from '../backend/adminContentRoutes.js';
import {
  sendRegistrationOtp,
  verifyRegistrationOtp,
} from '../services/public/publicOtpService.js';
import {
  getPublicSiteSettings,
  getPublicRegionsWithWoredas,
  submitPublicContact,
  subscribePublicNewsletter,
} from '../services/public/publicContentService.js';

export const publicRouter = Router();

// Ensure tmp upload directory exists
const tmpDir = path.resolve(PRIVATE_UPLOAD_PATH, 'temp');
if (!fs.existsSync(tmpDir)) {
  fs.mkdirSync(tmpDir, { recursive: true });
}

// Dedicated Multer for Public Registration
const registrationUpload = multer({
  dest: tmpDir,
  limits: { fileSize: 5 * 1024 * 1024, files: 32, fields: 250 },
  fileFilter: (_req, file, cb) => {
    const ext = path.extname(file.originalname).toLowerCase();
    const allowed = ['.pdf', '.jpg', '.jpeg', '.png', '.webp'];
    const mimeAllowed = ['application/pdf', 'image/jpeg', 'image/png', 'image/webp'];
    if (!allowed.includes(ext) || !mimeAllowed.includes(file.mimetype)) {
      return cb(new Error('Invalid file type. Upload PDF, JPG, PNG or WEBP files only.'));
    }
    cb(null, true);
  },
}).fields([
  // Official OHPEA form document slots
  { name: 'passportPhoto', maxCount: 1 },
  { name: 'idDocument', maxCount: 1 },
  { name: 'cvCompanyProfile', maxCount: 1 },
  { name: 'academicCertificates', maxCount: 10 },
  { name: 'professionalLicensesBusinessRegistration', maxCount: 10 },
  { name: 'paymentProof', maxCount: 1 },
  // Backward-compatible field names used by earlier public clients
  { name: 'credentialDocs', maxCount: 10 },
  { name: 'credentials', maxCount: 5 },
]);

// Rate Limiters: 100 req/min global, 5 req/min on OTP routes (with test headroom in dev)
const globalPublicLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many requests. Please slow down.' },
});

const otpRouteLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: process.env.NODE_ENV === 'production' ? 5 : 100,
  standardHeaders: true,
  legacyHeaders: false,
  message: { success: false, error: 'Too many OTP requests from this IP. Please try again later.' },
});

publicRouter.use(globalPublicLimiter);

// CMS content should reflect the latest Admin save/publish state on the next public request.
publicRouter.use((req: Request, res: Response, next: NextFunction) => {
  if (req.method === 'GET') res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate');
  next();
});

/* 2.1 GET /api/public/site-settings */
publicRouter.get('/site-settings', async (req: Request, res: Response) => {
  try {
    const data = await getPublicSiteSettings();
    return success(res, data);
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

const PUBLIC_STATS_CONTRACT_VERSION = 1;

/* 2.2 GET /api/public/stats */
const statsHandler = async (_req: Request, res: Response) => {
  try {
    const membersResult = await query(`SELECT COUNT(*)::int AS total FROM members WHERE membership_status = 'active'`);
    const counters = await readSetting('stats');
    const toInt = (v: unknown): number => {
      const n = Number(v);
      return Number.isFinite(n) ? Math.max(0, Math.trunc(n)) : 0;
    };
    const data = {
      totalMembers: toInt(membersResult.rows[0]?.total),
      accreditedHotels: toInt(counters.accreditedHotels),
      certifiedGuides: toInt(counters.certifiedGuides),
      trainingGraduates: toInt(counters.trainingGraduates),
    };
    res.setHeader('X-Contract-Version', String(PUBLIC_STATS_CONTRACT_VERSION));
    res.setHeader('Cache-Control', 'public, max-age=60');
    return res.json({ success: true, data });
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
};

publicRouter.get('/stats', statsHandler);

/* 2.3 GET /api/public/programs & /:slug */
publicRouter.get('/programs', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT * FROM programs WHERE is_active = true ORDER BY sort_order ASC`
    );
    return success(res, result.rows.map(buildPublicProgram));
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

publicRouter.get('/programs/:slug', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT * FROM programs WHERE slug = $1 AND is_active = true`,
      [req.params.slug]
    );
    if (result.rows.length === 0) {
      return fail(res, 'Not found', 404);
    }
    return success(res, buildPublicProgram(result.rows[0]));
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.4 GET /api/public/announcements & /:slug */
publicRouter.get('/announcements', async (req: Request, res: Response) => {
  try {
    const page = Math.max(1, parseInt(String(req.query.page || '1'), 10));
    const limit = Math.min(50, Math.max(1, parseInt(String(req.query.limit || '10'), 10)));
    const offset = (page - 1) * limit;

    let whereClause = `WHERE status = 'published' AND (published_at IS NULL OR published_at <= NOW())`;
    const params: any[] = [];

    if (req.query.type) {
      params.push(req.query.type);
      whereClause += ` AND type = $${params.length}`;
    }

    const countRes = await query(`SELECT COUNT(*) as count FROM announcements ${whereClause}`, params);
    const total = parseInt(countRes.rows[0]?.count || '0', 10);
    const totalPages = Math.ceil(total / limit) || 1;

    params.push(limit);
    const limitParam = `$${params.length}`;
    params.push(offset);
    const offsetParam = `$${params.length}`;

    const listRes = await query(
      `SELECT * FROM announcements ${whereClause} ORDER BY published_at DESC NULLS LAST, created_at DESC LIMIT ${limitParam} OFFSET ${offsetParam}`,
      params
    );

    return paginated(res, listRes.rows.map(buildPublicAnnouncement), {
      page,
      pageSize: limit,
      total,
      totalPages,
    });
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

publicRouter.get('/announcements/:slug', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT * FROM announcements WHERE slug = $1 AND status = 'published' AND (published_at IS NULL OR published_at <= NOW())`,
      [req.params.slug]
    );
    if (result.rows.length === 0) {
      return fail(res, 'Not found', 404);
    }
    return success(res, buildPublicAnnouncement(result.rows[0]));
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.5 GET /api/public/partners */
publicRouter.get('/partners', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT * FROM partners WHERE is_active = true ORDER BY sort_order ASC, name ASC`
    );
    return success(res, result.rows.map(buildPublicPartner));
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.6 GET /api/public/activities */
publicRouter.get('/activities', async (req: Request, res: Response) => {
  try {
    const result = await query(
      `SELECT * FROM activities WHERE is_public = true ORDER BY activity_date DESC LIMIT 50`
    );
    return success(res, result.rows.map(buildPublicActivity));
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.7 GET /api/public/lookups/regions */
publicRouter.get('/lookups/regions', async (req: Request, res: Response) => {
  try {
    const data = await getPublicRegionsWithWoredas();
    return success(res, data);
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* GET /api/public/config */
publicRouter.get('/config', (_req: Request, res: Response) => {
  return success(res, { phoneOtpRequired: isPhoneOtpRequired() });
});

/* GET /api/public/translations/:lang */
publicRouter.get('/translations/:lang', (req: Request, res: Response) => {
  const lang = req.params.lang as keyof typeof translations;
  const dictionary = translations[lang];
  if (!dictionary) return fail(res, 'Unsupported language', 404);
  return success(res, dictionary);
});

/* GET /api/public/lookups - combined lookup payload for clients that request it */
publicRouter.get('/lookups', async (_req: Request, res: Response) => {
  try {
    const [regions, graduationLevels, fields, sectors, occupations] = await Promise.all([
      getPublicRegionsWithWoredas(),
      query('SELECT id, code, label FROM lookup_graduation_levels WHERE is_active = true ORDER BY sort_order ASC'),
      query('SELECT id, code, label FROM lookup_fields_of_study WHERE is_active = true ORDER BY sort_order ASC'),
      query('SELECT id, code, label FROM lookup_sectors WHERE is_active = true ORDER BY sort_order ASC'),
      query('SELECT id, code, label FROM lookup_occupation_types WHERE is_active = true ORDER BY sort_order ASC'),
    ]);
    return success(res, {
      regions,
      graduationLevels: graduationLevels.rows,
      fields: fields.rows,
      sectors: sectors.rows,
      occupations: occupations.rows,
    });
  } catch (err: any) {
    return fail(res, err.message || 'Could not load lookup data', 500);
  }
});

/* GET /api/public/objectives?kind= */
publicRouter.get('/objectives', async (req: Request, res: Response) => {
  try {
    const kind = typeof req.query.kind === 'string' ? req.query.kind : '';
    const result = kind
      ? await query('SELECT * FROM objectives WHERE kind = $1 ORDER BY sort_order ASC', [kind])
      : await query('SELECT * FROM objectives ORDER BY kind ASC, sort_order ASC');
    return success(res, result.rows.map((r: any) => ({
      id: r.id, kind: r.kind, title: r.title, description: r.description, sortOrder: Number(r.sort_order) || 0,
    })));
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* GET /api/public/lookups/{graduation-levels|fields|sectors|occupations} */
const LOOKUP_TABLES: Record<string, string> = {
  'graduation-levels': 'lookup_graduation_levels',
  fields: 'lookup_fields_of_study',
  sectors: 'lookup_sectors',
  occupations: 'lookup_occupation_types',
};
publicRouter.get('/lookups/:type', async (req: Request, res: Response) => {
  const table = LOOKUP_TABLES[req.params.type];
  if (!table) return fail(res, 'Unknown lookup type', 404);
  try {
    const result = await query(`SELECT id, code, label FROM ${table} WHERE is_active = true ORDER BY sort_order ASC`);
    return success(res, result.rows);
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.8 POST /api/public/registrations (multipart/form-data) */
publicRouter.post('/registrations', (req: Request, res: Response, next: NextFunction) => {
  registrationUpload(req, res, async (uploadErr: any) => {
    if (uploadErr) {
      const partialFiles = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      for (const list of Object.values(partialFiles || {})) {
        for (const file of list) {
          if (file?.path && fs.existsSync(file.path)) fs.rmSync(file.path, { force: true });
        }
      }
      return fail(res, uploadErr.message || 'File upload error', 400);
    }

    try {
      const files = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      const idDocFile = files?.['idDocument']?.[0];
      const extraDocs: UploadedDoc[] = [
        ...(files?.['passportPhoto'] || []).map((file) => ({ file, kind: 'credential' as const, category: 'passportPhoto' })),
        ...(files?.['credentialDocs'] || []).map((file) => ({ file, kind: 'credential' as const, category: 'credential' })),
        ...(files?.['credentials'] || []).map((file) => ({ file, kind: 'credential' as const, category: 'credential' })),
        ...(files?.['academicCertificates'] || []).map((file) => ({ file, kind: 'credential' as const, category: 'academicCertificate' })),
        ...(files?.['professionalLicensesBusinessRegistration'] || []).map((file) => ({ file, kind: 'credential' as const, category: 'professionalLicenseOrBusinessRegistration' })),
        ...(files?.['paymentProof'] || []).map((file) => ({ file, kind: 'credential' as const, category: 'paymentProof' })),
        ...(files?.['cvCompanyProfile'] || []).map((file) => ({ file, kind: 'cv' as const, category: 'cvCompanyProfile' })),
      ];
      const discardUploads = () => {
        for (const list of Object.values(files || {})) for (const f of list) fs.rmSync(f.path, { force: true });
      };

      // Normalize gender: the form may send "Male" or "Female" (capitalized).
      if (req.body.gender && typeof req.body.gender === 'string') {
        req.body.gender = req.body.gender.toLowerCase();
      }

      // Parse the complete wizard payload before validating. Only the final wizard step
      // is mounted in the DOM, so multipart fields alone do not contain earlier-step values.
      if (typeof req.body.officialFormData === 'string') {
        try {
          const parsed = JSON.parse(req.body.officialFormData);
          if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Expected an object');
          req.body = { ...parsed, ...req.body, officialFormData: parsed };
        } catch {
          discardUploads();
          return fail(res, 'officialFormData must contain valid JSON', 400);
        }
      }

      const validation = validateRegistrationInput(req.body, idDocFile, extraDocs);
      if (!validation.isValid) {
        discardUploads();
        return fail(res, 'Validation failed', 400, validation.fields);
      }
      const member = await processRegistrationFilesAndSave(req.body, idDocFile!, extraDocs);

      // Registration is already committed. SMS is best-effort and must not make a
      // successful application appear to have failed if a provider/log is unavailable.
      try {
        await sendRegistrationSms('registration_received', {
          memberId: member.memberId,
          memberNo: member.memberNo,
          fullName: String(req.body.fullName || '').trim(),
          phone: String(req.body.phone || '').trim(),
        });
      } catch (smsError) {
        console.error('[SMS] Registration-received notification failed:', smsError);
      }

      return res.status(201).json({
        success: true,
        data: {
          memberId: member.memberId,
          memberNo: member.memberNo,
          registrationStatus: 'pending',
          membershipStatus: 'pending',
          message: 'Application received. Our team will review it shortly.',
        },
      });
    } catch (err: any) {
      // Multer writes temporary files before validation/database work. Always remove
      // any file that has not already been moved into the member's private directory.
      const uploaded = req.files as { [fieldname: string]: Express.Multer.File[] } | undefined;
      for (const list of Object.values(uploaded || {})) {
        for (const file of list) {
          if (file?.path && fs.existsSync(file.path)) fs.rmSync(file.path, { force: true });
        }
      }
      if (err instanceof DuplicateRegistrationError) {
        return fail(res, err.message, 409);
      }
      if (err instanceof RegistrationValidationError) {
        return fail(res, 'Validation failed', 400, err.fields);
      }
      return fail(res, err.message, 500);
    }
  });
});

/* 2.9 POST /api/public/registrations/otp/send */
publicRouter.post('/registrations/otp/send', otpRouteLimiter, async (req: Request, res: Response) => {
  try {
    const phone = normalizeEthiopianPhone(String(req.body?.phone || ''));
    const result = await sendRegistrationOtp(phone);
    if (!result.success) {
      return fail(res, result.error || 'Failed to send OTP', 400);
    }
    const responseData: any = { message: 'OTP sent' };
    if ((process.env.NODE_ENV === 'development' || process.env.NODE_ENV === 'test') && (result as any).code) {
      responseData.code = (result as any).code;
    }
    return success(res, responseData);
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.10 POST /api/public/registrations/otp/verify */
publicRouter.post('/registrations/otp/verify', otpRouteLimiter, async (req: Request, res: Response) => {
  try {
    const phone = normalizeEthiopianPhone(String(req.body?.phone || ''));
    const code = String(req.body?.code || '');
    const result = await verifyRegistrationOtp(phone, code);
    if (!result.success) {
      return fail(res, result.error || 'Invalid or expired code', 400);
    }
    return success(res, { verified: true });
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.11 POST /api/public/contact */
publicRouter.post('/contact', async (req: Request, res: Response) => {
  try {
    const { fullName, email, phone, subject, message } = req.body;
    const fields: Record<string, string> = {};

    if (!fullName || typeof fullName !== 'string' || fullName.trim().length === 0) {
      fields.fullName = 'Full name is required';
    }
    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      fields.email = 'Valid email is required';
    }
    if (!subject || typeof subject !== 'string' || subject.trim().length === 0) {
      fields.subject = 'Subject is required';
    }
    if (!message || typeof message !== 'string' || message.trim().length < 10 || message.trim().length > 2000) {
      fields.message = 'Message must be between 10 and 2000 characters';
    }

    if (Object.keys(fields).length > 0) {
      return fail(res, 'Validation failed', 400, fields);
    }

    await submitPublicContact({ fullName, email, phone: typeof phone === 'string' ? phone : '', subject, message });
    return success(res, { message: 'Message received' });
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});

/* 2.12 POST /api/public/newsletter */
publicRouter.post('/newsletter', async (req: Request, res: Response) => {
  try {
    const { email, name, language } = req.body;
    const fields: Record<string, string> = {};

    if (!email || typeof email !== 'string' || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
      fields.email = 'Valid email is required';
    }
    if (language !== undefined && language !== null && !['en', 'om', 'am', 'ar', 'fr'].includes(language)) {
      fields.language = 'Language must be one of: en, om, am, ar, fr';
    }

    if (Object.keys(fields).length > 0) {
      return fail(res, 'Validation failed', 400, fields);
    }

    await subscribePublicNewsletter({ email, name, language });
    return success(res, { message: 'Subscribed' });
  } catch (err: any) {
    return fail(res, err.message, 500);
  }
});