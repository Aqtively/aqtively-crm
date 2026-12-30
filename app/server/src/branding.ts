import type { Db } from './db.js';

export interface Branding {
  brand_name: string;
  brand_tagline: string | null;
  logo_url: string | null;
  color_primary: string;
  color_accent: string;
  color_bg: string;
}

export type BrandingInput = Omit<Branding, 'brand_tagline' | 'logo_url'> & {
  brand_tagline?: string | null;
  logo_url?: string | null;
};

export const DEFAULT_BRANDING: Branding = {
  brand_name: 'Aqtively CRM',
  brand_tagline: null,
  logo_url: null,
  color_primary: '#0f1e3d',
  color_accent: '#f0a020',
  color_bg: '#f4f6fb',
};

/** Read the current tenant's branding. */
export async function getBranding(client: Db, tenantId: string): Promise<Branding> {
  const { rows } = await client.query(
    `select brand_name, brand_tagline, logo_url, color_primary, color_accent, color_bg
       from tenants where id = $1 limit 1`,
    [tenantId],
  );
  const r = rows[0];
  if (!r) return { ...DEFAULT_BRANDING };
  return {
    brand_name: (r.brand_name as string) || DEFAULT_BRANDING.brand_name,
    brand_tagline: (r.brand_tagline as string | null) ?? null,
    logo_url: (r.logo_url as string | null) ?? null,
    color_primary: (r.color_primary as string) || DEFAULT_BRANDING.color_primary,
    color_accent: (r.color_accent as string) || DEFAULT_BRANDING.color_accent,
    color_bg: (r.color_bg as string) || DEFAULT_BRANDING.color_bg,
  };
}

export async function updateBranding(
  client: Db,
  tenantId: string,
  input: BrandingInput,
  userId: string,
  ip?: string | null,
): Promise<Branding> {
  const before = await getBranding(client, tenantId);
  const next: Branding = {
    brand_name: input.brand_name.trim(),
    brand_tagline: input.brand_tagline?.trim() || null,
    logo_url: input.logo_url?.trim() || null,
    color_primary: input.color_primary.toLowerCase(),
    color_accent: input.color_accent.toLowerCase(),
    color_bg: input.color_bg.toLowerCase(),
  };
  await client.query(
    `update tenants
        set brand_name = $1, brand_tagline = $2, logo_url = $3,
            color_primary = $4, color_accent = $5, color_bg = $6
      where id = $7`,
    [next.brand_name, next.brand_tagline, next.logo_url, next.color_primary, next.color_accent, next.color_bg, tenantId],
  );
  await client.query(
    `insert into audit_events (tenant_id, actor_type, actor_id, action, entity_type, entity_id, before, after, ip)
     values ($1, 'user', $2, 'tenant.branding_updated', 'tenant', $3, $4, $5, $6)`,
    [tenantId, userId, tenantId, JSON.stringify(before), JSON.stringify(next), ip ?? null],
  );
  return next;
}
