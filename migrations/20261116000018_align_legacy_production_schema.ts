import type { Pool } from 'pg';

/**
 * Align older production schemas with the columns read by the current public and
 * admin endpoints. All changes are additive and preserve existing member IDs.
 */
export async function up(pool: Pool | any): Promise<void> {
  // Older installations used member_id as the member primary identifier.
  await pool.query(`ALTER TABLE members ADD COLUMN IF NOT EXISTS id TEXT;`);
  const memberIdColumn = await pool.query(`
    SELECT 1 FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'members' AND column_name = 'member_id'
  `);
  if (memberIdColumn.rows.length) {
    await pool.query(`UPDATE members SET id = member_id::text WHERE id IS NULL OR id = '';`);
  }
  await pool.query(`UPDATE members SET id = gen_random_uuid()::text WHERE id IS NULL OR id = '';`);
  await pool.query(`ALTER TABLE members ALTER COLUMN id SET NOT NULL;`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_members_id_compat_unique ON members(id);`);

  await pool.query(`ALTER TABLE members
    ADD COLUMN IF NOT EXISTS member_no TEXT,
    ADD COLUMN IF NOT EXISTS full_name TEXT,
    ADD COLUMN IF NOT EXISTS phone TEXT,
    ADD COLUMN IF NOT EXISTS email TEXT,
    ADD COLUMN IF NOT EXISTS gender TEXT DEFAULT 'unspecified',
    ADD COLUMN IF NOT EXISTS date_of_birth DATE,
    ADD COLUMN IF NOT EXISTS region_id TEXT,
    ADD COLUMN IF NOT EXISTS registration_status TEXT DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS membership_status TEXT DEFAULT 'pending',
    ADD COLUMN IF NOT EXISTS occupation_type TEXT,
    ADD COLUMN IF NOT EXISTS sector_id TEXT,
    ADD COLUMN IF NOT EXISTS field_of_study_id TEXT,
    ADD COLUMN IF NOT EXISTS graduation_level_id TEXT,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS membership_category TEXT,
    ADD COLUMN IF NOT EXISTS nationality TEXT,
    ADD COLUMN IF NOT EXISTS emergency_contact_name TEXT,
    ADD COLUMN IF NOT EXISTS emergency_contact_phone TEXT,
    ADD COLUMN IF NOT EXISTS business_tin TEXT,
    ADD COLUMN IF NOT EXISTS employment_status TEXT,
    ADD COLUMN IF NOT EXISTS year_established INT,
    ADD COLUMN IF NOT EXISTS zone_sub_city TEXT,
    ADD COLUMN IF NOT EXISTS woreda TEXT,
    ADD COLUMN IF NOT EXISTS institution_name TEXT,
    ADD COLUMN IF NOT EXISTS skills TEXT,
    ADD COLUMN IF NOT EXISTS expertise_areas JSONB DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS interests JSONB DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS registration_details JSONB NOT NULL DEFAULT '{}'::jsonb;
  `);
  await pool.query(`UPDATE members SET member_no = COALESCE(member_no, id) WHERE member_no IS NULL;`);

  await pool.query(`ALTER TABLE programs
    ADD COLUMN IF NOT EXISTS slug TEXT,
    ADD COLUMN IF NOT EXISTS icon TEXT DEFAULT '',
    ADD COLUMN IF NOT EXISTS title JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS summary JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS body JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS order_index INT DEFAULT 0;
  `);
  await pool.query(`ALTER TABLE announcements
    ADD COLUMN IF NOT EXISTS slug TEXT,
    ADD COLUMN IF NOT EXISTS type TEXT DEFAULT 'announcement',
    ADD COLUMN IF NOT EXISTS title JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS summary JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS body JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'published',
    ADD COLUMN IF NOT EXISTS published_at TIMESTAMPTZ,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW(),
    ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ DEFAULT NOW();
  `);
  await pool.query(`ALTER TABLE partners
    ADD COLUMN IF NOT EXISTS name TEXT,
    ADD COLUMN IF NOT EXISTS partner_type TEXT DEFAULT 'partner',
    ADD COLUMN IF NOT EXISTS logo_url TEXT,
    ADD COLUMN IF NOT EXISTS website_url TEXT,
    ADD COLUMN IF NOT EXISTS sort_order INT DEFAULT 0,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS is_published BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS order_index INT DEFAULT 0;
  `);
  await pool.query(`ALTER TABLE activities
    ADD COLUMN IF NOT EXISTS title JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS description JSONB DEFAULT '{}'::jsonb,
    ADD COLUMN IF NOT EXISTS activity_date DATE DEFAULT CURRENT_DATE,
    ADD COLUMN IF NOT EXISTS image_url TEXT,
    ADD COLUMN IF NOT EXISTS location TEXT,
    ADD COLUMN IF NOT EXISTS is_public BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS is_demo BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
  `);

  await pool.query(`ALTER TABLE payments
    ADD COLUMN IF NOT EXISTS member_id TEXT,
    ADD COLUMN IF NOT EXISTS amount_etb NUMERIC(12,2) DEFAULT 0,
    ADD COLUMN IF NOT EXISTS period TEXT DEFAULT 'annual',
    ADD COLUMN IF NOT EXISTS period_start DATE DEFAULT CURRENT_DATE,
    ADD COLUMN IF NOT EXISTS period_end DATE DEFAULT CURRENT_DATE,
    ADD COLUMN IF NOT EXISTS method TEXT DEFAULT 'other',
    ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'paid',
    ADD COLUMN IF NOT EXISTS paid_at TIMESTAMPTZ DEFAULT NOW();
  `);
  await pool.query(`ALTER TABLE lookup_sectors ADD COLUMN IF NOT EXISTS label JSONB DEFAULT '{}'::jsonb;`);
  await pool.query(`ALTER TABLE lookup_fields_of_study ADD COLUMN IF NOT EXISTS label JSONB DEFAULT '{}'::jsonb;`);
  await pool.query(`ALTER TABLE lookup_graduation_levels ADD COLUMN IF NOT EXISTS label JSONB DEFAULT '{}'::jsonb;`);
  await pool.query(`ALTER TABLE regions ADD COLUMN IF NOT EXISTS name JSONB DEFAULT '{}'::jsonb;`);
  await pool.query(`ALTER TABLE admin_users
    ADD COLUMN IF NOT EXISTS id TEXT,
    ADD COLUMN IF NOT EXISTS username TEXT,
    ADD COLUMN IF NOT EXISTS full_name TEXT,
    ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS permissions TEXT[] NOT NULL DEFAULT '{}';
  `);
  await pool.query(`UPDATE admin_users SET id = username WHERE id IS NULL OR id = '';`);
  await pool.query(`UPDATE admin_users SET id = gen_random_uuid()::text WHERE id IS NULL OR id = '';`);
  await pool.query(`ALTER TABLE admin_users ALTER COLUMN id SET NOT NULL;`);
  await pool.query(`CREATE UNIQUE INDEX IF NOT EXISTS idx_admin_users_id_compat_unique ON admin_users(id);`);
  await pool.query(`UPDATE admin_users SET full_name = COALESCE(full_name, username) WHERE full_name IS NULL;`);
  await pool.query(`ALTER TABLE audit_logs
    ADD COLUMN IF NOT EXISTS admin_id TEXT,
    ADD COLUMN IF NOT EXISTS action TEXT DEFAULT 'system',
    ADD COLUMN IF NOT EXISTS entity TEXT DEFAULT 'system',
    ADD COLUMN IF NOT EXISTS entity_id TEXT,
    ADD COLUMN IF NOT EXISTS before JSONB,
    ADD COLUMN IF NOT EXISTS after JSONB,
    ADD COLUMN IF NOT EXISTS ip TEXT,
    ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ DEFAULT NOW();
  `);
}

export async function down(_pool: Pool | any): Promise<void> {
  // Deliberately no destructive rollback: compatibility columns may contain live data.
}
