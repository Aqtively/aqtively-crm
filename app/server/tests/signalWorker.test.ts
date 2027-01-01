import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

interface WorkerModule {
  parseCsv: (text: string) => string[][];
  parseMdyDate: (value: string) => string | null;
  decodeDbprRow: (cols: string[]) => Record<string, any> | null;
  buildCandidates: (rows: string[][], config: Record<string, unknown>, now?: Date, sourceKey?: string) => { scanned: number; candidates: Record<string, any>[] };
  runJob: (
    job: { run_id: string; source_key: string; dataset_url: string; config: Record<string, unknown> },
    fetchImpl?: typeof fetch,
    now?: Date,
  ) => Promise<{ status: string; rows_scanned: number; candidates: Record<string, any>[] }>;
}

let worker: WorkerModule;

const NOW = new Date('2027-01-01T12:00:00Z');
const FLAG = 'x';

/** Build a 21-column DBPR construction row. */
function row(over: Partial<Record<number, string>> = {}): string[] {
  const base = ['06', 'CBC', 'DOE, JANE', '', '', '1 MAIN ST', '', '', 'TAMPA', 'FL', '33601', '52', '0000001', 'C', 'A', '12/15/2026', '12/15/2026', '08/31/2028', '', '', 'CBC0000001', ''];
  for (const [i, v] of Object.entries(over)) base[Number(i)] = v as string;
  return base;
}

beforeAll(async () => {
  const workerUrl = new URL('../../worker/signal_worker.mjs', import.meta.url).href;
  worker = (await import(workerUrl)) as WorkerModule;
});

afterAll(() => {
  vi.unstubAllGlobals();
});

describe('signal worker CSV and DBPR decoding', () => {
  it('parses quoted CSV with commas inside names and CRLF line ends', () => {
    const text = '"06","CBC","ERGLE, GERALD K","ACME, LLC","","1 MAIN ST","","","OCALA","FL","34471","52","0006261","C","A","","08/11/2026","08/31/2028","","","CBC006261",""\r\n' +
      '"06","CBC","CRACCHIOLO, SAM A JR","","","8483 GRAND PRIX LANE","","","BOYNTON BEACH","FL","33472","60","0015061","C","I","01/03/1980","09/29/2010","08/31/2028","","","CBC015061",""\r\n';
    const rows = worker.parseCsv(text);
    expect(rows).toHaveLength(2);
    expect(rows[0][2]).toBe('ERGLE, GERALD K');
    expect(rows[0][3]).toBe('ACME, LLC');
    expect(rows[0][20]).toBe('CBC006261');
    expect(rows[1][15]).toBe('01/03/1980');
  });

  it('parses MM/DD/YYYY dates and rejects bad dates', () => {
    expect(worker.parseMdyDate('01/04/1980')).toBe('1980-01-04');
    expect(worker.parseMdyDate('12/15/2026')).toBe('2026-12-15');
    expect(worker.parseMdyDate('')).toBeNull();
    expect(worker.parseMdyDate('13/40/2020')).toBeNull();
    expect(worker.parseMdyDate('2020-01-01')).toBeNull();
    expect(worker.parseMdyDate('02/30/2020')).toBeNull();
  });

  it('decodes a DBPR row to the fields the engine needs', () => {
    const decoded = worker.decodeDbprRow(row({ 2: 'WALTERS, DENNIS D', 3: 'BUILDING CONCEPTS OF TAMPA BAY, LLC', 15: '01/04/1980', 20: 'CBC006231' }));
    expect(decoded).toMatchObject({
      occupation_code: 'CBC',
      licensee_name: 'WALTERS, DENNIS D',
      dba: 'BUILDING CONCEPTS OF TAMPA BAY, LLC',
      address_line1: '1 MAIN ST',
      city: 'TAMPA',
      state: 'FL',
      zip: '33601',
      license_number: 'CBC006231',
      primary_status: 'C',
      secondary_status: 'A',
      original_date: '1980-01-04',
    });
    // Short rows and rows without a license number are skipped.
    expect(worker.decodeDbprRow(['06', 'CBC'])).toBeNull();
    expect(worker.decodeDbprRow(row({ 12: '', 20: '' }))).toBeNull();
    // Missing full license uses the short sequence.
    expect(worker.decodeDbprRow(row({ 20: '' }))?.license_number).toBe('0000001');
    // DBPR puts "INDIVIDUAL" in the DBA field when there is no business name.
    expect(worker.decodeDbprRow(row({ 3: 'INDIVIDUAL' }))?.dba).toBe('');
  });
});

describe('signal worker candidate detection', () => {
  const config = { cities: ['TAMPA'], zips: ['33617'], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds a new active license in the target city', () => {
    const rows = [row({ 2: 'NEW, OWNER', 3: 'NEW BUILDERS LLC', 15: '12/15/2026', 20: 'CBC099001' })];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW);
    expect(scanned).toBe(1);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'license_new',
      external_id: 'CBC099001',
      business_name: 'NEW BUILDERS LLC',
      dba: 'NEW BUILDERS LLC',
      person_name: 'NEW, OWNER',
      city: 'TAMPA',
      zip: '33601',
      event_date: '2026-12-15',
      scores: { key_person: 40, buy_sell: 30 },
    });
    expect(candidates[0].evidence_text).toContain('CBC099001');
    expect(candidates[0].evidence_text).toContain('2026-12-15');
  });

  it('finds a long-tenure business in a target ZIP code and skips rows outside the area, inactive or old-format', () => {
    const rows = [
      row({ 2: 'WALTERS, DENNIS D', 3: 'BUILDING CONCEPTS OF TAMPA BAY, LLC', 10: '33617', 15: '01/04/1980', 20: 'CBC006231' }),
      // Outside both city and ZIP.
      row({ 2: 'OTHER, OWNER', 3: 'MIAMI BUILDERS LLC', 8: 'MIAMI', 10: '33101', 15: '01/04/1980', 20: 'CBC006999' }),
      // Inactive secondary status is skipped when active_only is on.
      row({ 2: 'OLD, OWNER', 3: 'INACTIVE BUILDERS LLC', 14: 'I', 15: '01/04/1980', 20: 'CBC006998' }),
      // Suspended primary status is skipped.
      row({ 2: 'SUSP, OWNER', 3: 'SUSPENDED BUILDERS LLC', 13: 'S', 15: '01/04/1980', 20: 'CBC006997' }),
      // Blank original date cannot be scored.
      row({ 2: 'BLANK, OWNER', 3: 'NO DATE BUILDERS LLC', 15: '', 20: 'CBC006996' }),
      // Individual licensee with no DBA: not a long-tenure business signal.
      row({ 2: 'INDIVIDUAL, OWNER', 3: '', 15: '01/04/1980', 20: 'CBC006995' }),
    ];
    const { candidates } = worker.buildCandidates(rows, config, NOW);
    expect(candidates).toHaveLength(1);
    expect(candidates[0]).toMatchObject({
      type: 'license_long_tenure',
      external_id: 'CBC006231',
      business_name: 'BUILDING CONCEPTS OF TAMPA BAY, LLC',
      city: 'TAMPA',
      zip: '33617',
      original_date: '1980-01-04',
      scores: { buy_sell: 55, key_person: 40 },
    });
    expect(candidates[0].evidence_text).toContain('1980-01-04');
  });

  it('applies the new-license window, occupation filter and disabled toggles', () => {
    const oldNew = row({ 3: 'OLD LICENSE LLC', 15: '10/01/2026', 20: 'CBC099002' }); // 92 days old
    const freshCac = row({ 1: 'CAC', 3: 'COOL AIR LLC', 15: '12/20/2026', 20: 'CAC099003' });
    // Default 60-day window: the 92-day license is not "new".
    expect(worker.buildCandidates([oldNew, freshCac], config, NOW).candidates.map((c) => c.external_id)).toEqual(['CAC099003']);
    // Tighter window excludes the 12-day license too.
    expect(worker.buildCandidates([freshCac], { ...config, new_license_days: 5 }, NOW).candidates).toEqual([]);
    // Occupation filter keeps only CBC.
    expect(worker.buildCandidates([oldNew, freshCac], { ...config, occupation_codes: ['CBC'], new_license_days: 100 }, NOW).candidates.map((c) => c.external_id)).toEqual(['CBC099002']);
    // Both toggles off -> no candidates.
    expect(worker.buildCandidates([oldNew, freshCac], { ...config, include_new_license: false, include_long_tenure: false }, NOW).candidates).toEqual([]);
  });

  it('returns nothing when no city or ZIP filter is set', () => {
    const rows = [row({ 3: 'SOME BUILDERS LLC', 15: '12/15/2026', 20: 'CBC099001' })];
    expect(worker.buildCandidates(rows, { cities: [], zips: [] }, NOW)).toEqual({ scanned: 1, candidates: [] });
    // City match ignores case and extra spaces.
    expect(worker.buildCandidates(rows, { cities: [' tampa '], zips: [] }, NOW).candidates).toHaveLength(1);
  });

  it('caps a run at 200 candidates, newest new licenses first', () => {
    const rows: string[][] = [];
    for (let i = 0; i < 240; i += 1) {
      const day = String(1 + (i % 28)).padStart(2, '0');
      rows.push(row({ 2: `OWNER ${i}`, 3: `BUILDERS ${String(i).padStart(3, '0')} LLC`, 15: `12/${day}/2026`, 20: `CBC1${String(i).padStart(5, '0')}` }));
    }
    const { candidates } = worker.buildCandidates(rows, config, NOW);
    expect(candidates).toHaveLength(200);
    expect(candidates[0].type).toBe('license_new');
    expect(candidates.every((c) => c.source_url === '')).toBe(true);
  });
});

describe('Washington L&I candidate detection', () => {
  const header = ['businessname', 'contractorlicensenumber', 'contractorlicensetypecode', 'contractorlicensetypecodedesc', 'address1', 'address2', 'city', 'state', 'zip', 'phonenumber', 'licenseeffectivedate', 'licenseexpirationdate', 'businesstypecode', 'businesstypecodedesc', 'specialtycode1', 'specialtycode1desc', 'specialtycode2', 'specialtycode2desc', 'ubi', 'primaryprincipalname', 'statuscode', 'contractorlicensestatus', 'contractorlicensesuspenddate'];
  const waRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(23).fill('');
    r[0] = 'ACME BUILDERS LLC'; r[1] = 'ACMEBB123AB'; r[2] = 'CC'; r[3] = 'CONSTRUCTION CONTRACTOR';
    r[4] = '1 MAIN ST'; r[6] = 'SPOKANE'; r[7] = 'WA'; r[8] = '99202'; r[9] = '5095550100';
    r[10] = '12/10/2026'; r[11] = '12/10/2028'; r[19] = 'DOE, JANE'; r[20] = 'A'; r[21] = 'ACTIVE';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['SPOKANE'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds a new active Washington license and skips out-of-area, inactive and non-WA rows', () => {
    const rows = [
      header,
      waRow({ 0: 'NEW SPOKANE BUILDERS LLC', 1: 'NEWWA001' }),
      waRow({ 0: 'EXPIRED BUILDERS LLC', 1: 'OLDWA001', 21: 'EXPIRED' }),
      waRow({ 0: 'PORTLAND BUILDERS LLC', 1: 'ORWA001', 6: 'PORTLAND', 7: 'OR', 8: '97201' }),
      waRow({ 0: 'OLD SPOKANE BUILDERS LLC', 1: 'OLDLONG001', 10: '05/01/1990' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'wa_lni_construction');
    expect(scanned).toBe(4);
    expect(candidates.map((c) => c.external_id).sort()).toEqual(['NEWWA001', 'OLDLONG001']);
    const fresh = candidates.find((c) => c.external_id === 'NEWWA001')!;
    expect(fresh).toMatchObject({
      type: 'license_new',
      business_name: 'NEW SPOKANE BUILDERS LLC',
      city: 'SPOKANE',
      state: 'WA',
      zip: '99202',
      occupation_code: 'CC',
      person_name: 'DOE, JANE',
      original_date: '2026-12-10',
    });
    expect(fresh.evidence_text).toContain('Washington L&I contractor license NEWWA001');
    const old = candidates.find((c) => c.external_id === 'OLDLONG001')!;
    expect(old).toMatchObject({ type: 'license_long_tenure', original_date: '1990-05-01' });
    expect(old.evidence_text).toContain('licensed since 1990-05-01');
  });

  it('applies the WA license type filter and returns nothing without an area', () => {
    const rows = [header, waRow({ 1: 'ECWA001', 2: 'EC', 3: 'ELECTRICAL CONTRACTOR' }), waRow({ 1: 'CCWA001' })];
    const filtered = worker.buildCandidates(rows, { ...config, occupation_codes: ['EC'] }, NOW, 'wa_lni_construction');
    expect(filtered.candidates.map((c) => c.external_id)).toEqual(['ECWA001']);
    expect(worker.buildCandidates(rows, { cities: [], zips: [] }, NOW, 'wa_lni_construction').candidates).toEqual([]);
  });
});

describe('Oregon CCB candidate detection', () => {
  const header = ['license_number', 'license_type', 'related_key', 'related_type', 'county_code', 'county_name', 'lic_exp_date', 'orig_regis_date', 'bond_company', 'bond_amount', 'bond_exp_date', 'ins_company', 'ins_amount', 'ins_exp_date', 'full_name', 'address', 'city', 'state', 'zip_code', 'phone_number', 'fax_number', 'rmi_name', 'exempt_text', 'endorsement_text'];
  const orRow = (over: Partial<Record<number, string>> = {}): string[] => {
    const r = new Array(24).fill('');
    r[0] = '100215'; r[1] = 'RGC'; r[6] = '02/06/2028'; r[7] = '06/20/1994'; r[14] = 'BRUCE HUIE';
    r[15] = '1 MAIN ST'; r[16] = 'BROOKINGS'; r[17] = 'OR'; r[18] = '97415'; r[21] = 'BRUCE HUIE'; r[23] = 'Residential General Contractor';
    for (const [i, v] of Object.entries(over)) r[Number(i)] = v as string;
    return r;
  };
  const config = { cities: ['BROOKINGS'], zips: [], include_new_license: true, new_license_days: 60, include_long_tenure: true, min_years_open: 15, active_only: true };

  it('finds new and long-tenure Oregon licenses and skips out-of-area, out-of-state and blank-date rows', () => {
    const rows = [
      header,
      orRow(),
      orRow({ 0: '100301', 14: 'NEW OREGON BUILDERS LLC', 7: '12/10/2026' }),
      orRow({ 0: '100302', 14: 'OUT OF STATE BUILDERS LLC', 16: 'PORTLAND', 17: 'WA', 18: '98660' }),
      orRow({ 0: '100303', 14: 'ELSEWHERE BUILDERS LLC', 16: 'EUGENE', 18: '97401' }),
      orRow({ 0: '100304', 14: 'NO DATE BUILDERS LLC', 7: '' }),
    ];
    const { scanned, candidates } = worker.buildCandidates(rows, config, NOW, 'or_ccb_construction');
    expect(scanned).toBe(5);
    expect(candidates.map((c) => c.external_id).sort()).toEqual(['100215', '100301']);
    const fresh = candidates.find((c) => c.external_id === '100301')!;
    expect(fresh).toMatchObject({
      type: 'license_new',
      business_name: 'NEW OREGON BUILDERS LLC',
      city: 'BROOKINGS',
      state: 'OR',
      zip: '97415',
      occupation_code: 'RGC',
      original_date: '2026-12-10',
    });
    expect(fresh.evidence_text).toContain('Oregon CCB contractor license 100301');
    const old = candidates.find((c) => c.external_id === '100215')!;
    expect(old).toMatchObject({
      type: 'license_long_tenure',
      business_name: 'BRUCE HUIE',
      person_name: 'BRUCE HUIE',
      original_date: '1994-06-20',
    });
    expect(old.evidence_text).toContain('licensed since 1994-06-20');
  });

  it('applies the Oregon license type filter and returns nothing without an area', () => {
    const rows = [header, orRow({ 0: '100401', 1: 'CSC2', 14: 'APEX SYSTEMS INC', 7: '06/21/1994' }), orRow({ 0: '100402', 1: 'RGC' })];
    const filtered = worker.buildCandidates(rows, { ...config, occupation_codes: ['CSC2'] }, NOW, 'or_ccb_construction');
    expect(filtered.candidates.map((c) => c.external_id)).toEqual(['100401']);
    expect(worker.buildCandidates(rows, { cities: [], zips: [] }, NOW, 'or_ccb_construction').candidates).toEqual([]);
  });
});

describe('signal worker runJob', () => {
  it('downloads the public file and returns a done payload with the proof URL filled in', async () => {
    const csv = '"06","CBC","DOE, JANE","NEW BUILDERS LLC","","1 MAIN ST","","","TAMPA","FL","33601","52","0000001","C","A","12/15/2026","12/15/2026","08/31/2028","","","CBC099001",""\r\n';
    const fetchMock = vi.fn(async () => new Response(csv, { status: 200, headers: { 'Content-Type': 'text/csv' } }));
    const result = await worker.runJob(
      {
        run_id: 'r1',
        source_key: 'fl_dbpr_construction',
        dataset_url: 'https://example.test/construction.csv',
        config: { cities: ['TAMPA'], include_new_license: true, new_license_days: 60, include_long_tenure: false },
      },
      fetchMock as unknown as typeof fetch,
      NOW,
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('done');
    expect(result.rows_scanned).toBe(1);
    expect(result.candidates).toHaveLength(1);
    expect(result.candidates[0]).toMatchObject({
      type: 'license_new',
      business_name: 'NEW BUILDERS LLC',
      source_url: 'https://example.test/construction.csv',
    });
  });

  it('throws when the download fails', async () => {
    const fetchMock = vi.fn(async () => new Response('no', { status: 503 }));
    await expect(
      worker.runJob(
        { run_id: 'r2', source_key: 'fl_dbpr_construction', dataset_url: 'https://example.test/x.csv', config: { cities: ['TAMPA'] } },
        fetchMock as unknown as typeof fetch,
        NOW,
      ),
    ).rejects.toThrow('Download failed with HTTP 503');
  });
});
