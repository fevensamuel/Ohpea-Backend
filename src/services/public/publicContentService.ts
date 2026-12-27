import { query } from '../../backend/database.js';
import { readSetting } from '../../backend/adminContentRoutes.js';

export async function getPublicSiteSettings() {
  // Only operational contact details and social links are Admin-managed public settings.
  // Branding, navigation, page layout, mission, vision and objectives remain source-controlled.
  const [contact, socials] = await Promise.all([readSetting('contact'), readSetting('socials')]);
  const socialLinks = Array.isArray(socials)
    ? socials.filter((item: any) => item.enabled && /^https?:\/\//i.test(item.url || '')).sort((a: any, b: any) => a.sortOrder - b.sortOrder)
    : [];
  const phones = [contact.phonePrimary, contact.phoneSecondary].filter((p: string, i: number, a: string[]) => p && a.indexOf(p) === i);
  const emails = [contact.emailGeneral, contact.emailSupport].filter((e: string, i: number, a: string[]) => e && a.indexOf(e) === i);
  const coords = String(contact.mapCoordinates || '').trim();
  const mapLink = /^https?:\/\//i.test(coords) ? coords : coords ? `https://www.google.com/maps?q=${encodeURIComponent(coords)}` : '';

  return {
    contactPhones: phones,
    contactEmails: emails,
    address: contact.address || '',
    mapLink,
    workingHours: contact.workingHours || '',
    socialLinks,
    socials: socialLinks,
    social: Object.fromEntries(socialLinks.map((item: any) => [item.platform, item.url])),
    phone: phones[0] || '',
    email: emails[0] || '',
    hotlines: phones,
  };
}

export async function getPublicRegionsWithWoredas() {
  const regRes = await query(`SELECT id, name FROM regions WHERE is_active = true ORDER BY sort_order ASC`);
  const worRes = await query(`SELECT id, region_id, name FROM woredas ORDER BY name ASC`);

  const woredasByRegion: Record<string, any[]> = {};
  for (const w of worRes.rows) {
    if (!woredasByRegion[w.region_id]) {
      woredasByRegion[w.region_id] = [];
    }
    woredasByRegion[w.region_id].push({
      id: w.id,
      name: w.name,
    });
  }

  return regRes.rows.map((r: any) => {
    let regName = '';
    if (typeof r.name === 'object' && r.name !== null) {
      regName = r.name.en || Object.values(r.name)[0] || '';
    } else {
      regName = String(r.name || '');
    }
    return {
      id: r.id,
      name: regName,
      woredas: woredasByRegion[r.id] || [],
    };
  });
}

export async function submitPublicContact(data: {
  fullName: string;
  email: string;
  phone?: string;
  subject: string;
  message: string;
}) {
  const id = `msg-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
  await query(
    `INSERT INTO contact_messages (id, name, full_name, email, phone, subject, message, status, source, created_at)
     VALUES ($1, $2, $2, $3, $4, $5, $6, 'new', 'public_website', NOW())`,
    [id, data.fullName.trim(), data.email.trim(), (data.phone || '').trim(), data.subject.trim(), data.message.trim()]
  );
  return { id };
}

export async function subscribePublicNewsletter(data: {
  email: string;
  name?: string | null;
  language?: string | null;
}) {
  const cleanEmail = data.email.trim().toLowerCase();
  const cleanName = data.name ? String(data.name).trim() : null;
  const cleanLang = data.language ? String(data.language).trim().toLowerCase() : null;

  const existing = await query(`SELECT id FROM newsletter_subscribers WHERE email = $1`, [cleanEmail]);
  if (existing.rows.length === 0) {
    const id = `sub-${Date.now()}-${Math.floor(Math.random() * 1000)}`;
    await query(
      `INSERT INTO newsletter_subscribers (id, name, email, language, is_active, created_at)
       VALUES ($1, $2, $3, $4, true, NOW())`,
      [id, cleanName, cleanEmail, cleanLang]
    );
  } else {
    // Re-subscribing an existing email should reactivate its existing admin record.
    await query(
      `UPDATE newsletter_subscribers SET name = COALESCE($1, name), language = COALESCE($2, language), is_active = true WHERE email = $3`,
      [cleanName, cleanLang, cleanEmail]
    );
  }
}
